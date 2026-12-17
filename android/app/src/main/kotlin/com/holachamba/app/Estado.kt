package com.holachamba.app

import ai.vatio.ReplyStyle
import ai.vatio.Vatio
import ai.vatio.VatioChat
import ai.vatio.VatioException
import android.content.Context
import android.os.SystemClock
import android.telephony.TelephonyManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.time.Duration
import java.time.Instant
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/** La clave publicable del workspace de Chamba en Vatio: va dentro de la app (vatio.ai/docs/sdk/android). */
private const val CLAVE_VATIO = "vatpub_389ab4917959cc03483fdce5f26d6b4912c0cf4a1c1470aa"

/** Las pantallas que se abren encima del chat. */
enum class Pantalla { Ficha, Historial, Busqueda }

/** Un texto del JSON, o null si no viene o viene vacío (optString devuelve "null" para un null). */
fun JSONObject.texto(clave: String): String? = if (isNull(clave)) null else optString(clave).ifBlank { null }

/** La persona según GET /app/yo: su perfil (null si todavía no le cuenta a Chamba qué busca) y el token del chat. */
class Yo(val json: JSONObject) {
    /** Null para quien empezó en la app sin número. */
    val telefono get() = json.texto("telefono")
    val perfil: JSONObject? get() = json.optJSONObject("perfil")
    /** Null sin perfil: no hay búsqueda que pausar. */
    val avisosActivos: Boolean? get() = if (json.isNull("avisos_activos")) null else json.optBoolean("avisos_activos")
    val avisosNuevos get() = json.optInt("avisos_nuevos")
    val ref get() = json.texto("ref")
    val tokenChat get() = json.optJSONObject("chat")?.texto("token")
    val venceChat: Instant? get() = json.optJSONObject("chat")?.texto("vence")?.let { runCatching { Instant.parse(it) }.getOrNull() }
}

/**
 * El token para entrar: del link que manda Chamba (holachamba.com/a/<token>, solo o dentro del mensaje), del referrer
 * de la tienda (`token=<token>` o el token solo) o pegado tal cual.
 */
fun tokenDe(texto: String): String? {
    val t = texto.trim()
    Regex("""/a/([A-Za-z0-9._~-]+)""").find(t)?.let { return it.groupValues[1].trimEnd('.') }
    Regex("""(?:^|[?&])token=([A-Za-z0-9._~-]+)""").find(t)?.let { return it.groupValues[1] }
    // Mínimo 4, como el backend: el código de la cuenta de revisión de las tiendas (6 dígitos) se pega como su link.
    return t.takeIf { Regex("""[A-Za-z0-9_-]{4,64}""").matches(it) }
}

/**
 * La sesión y lo que la app sabe de la persona, para todas las pantallas. Vive en [App]: sobrevive a la actividad.
 * La sesión es un token por teléfono en preferencias privadas; también se guarda la última respuesta de /app/yo, para
 * abrir el chat al tiro sin esperar la red.
 */
class Estado(private val app: Context) {
    private val prefs = app.getSharedPreferences("chamba", Context.MODE_PRIVATE)
    private val http = OkHttpClient()
    private val vatio = Vatio(app, workspace = "chambeando", token = CLAVE_VATIO, client = http)
    private val scope = MainScope()

    var sesion by mutableStateOf(prefs.getString("sesion", null)); private set
    val api = Api(http.newBuilder().callTimeout(40, TimeUnit.SECONDS).build()) { sesion }

    var yo by mutableStateOf<Yo?>(null); private set
    /** Hay sesión pero todavía no se sabe nada de la persona. */
    var cargando by mutableStateOf(false); private set
    /** Canjeando el link de entrada. */
    var entrando by mutableStateOf(false); private set
    var chat by mutableStateOf<VatioChat?>(null); private set
    /** El chat está abriendo la conversación guardada: todavía no va el saludo. */
    var abriendoChat by mutableStateOf(false); private set

    /** Las pantallas abiertas encima del chat; la de más arriba, al final. */
    val pila = mutableStateListOf<Pantalla>()

    /** Lo que se le avisa a la persona abajo de la pantalla. Espera ahí si todavía no hay pantalla. */
    val mensajes = Channel<String>(Channel.BUFFERED)

    private var venceChat: Instant? = null
    private var chatCreado = 0L
    /** El token de FCM que ya tiene el backend para esta sesión. */
    private var pushEnviado: String? = null

    init {
        if (sesion != null) {
            yo = prefs.getString("yo", null)?.let { runCatching { Yo(JSONObject(it)) }.getOrNull() }
            cargando = yo == null
            actualizarChat()
            scope.launch {
                refrescar()
                cargando = false
            }
        } else if (primeraVez("referrer")) {
            scope.launch { leerReferrer() }
        }
    }

    /** true solo la primera vez que se pregunta por [clave] en este teléfono. */
    fun primeraVez(clave: String): Boolean {
        if (prefs.getBoolean(clave, false)) return false
        prefs.edit().putBoolean(clave, true).apply()
        return true
    }

    fun avisar(texto: String) {
        mensajes.trySend(texto)
    }

    /** Para lo que tiene que terminar aunque se cierre la pantalla, como mandar un mensaje. */
    fun enFondo(bloque: suspend CoroutineScope.() -> Unit) {
        scope.launch(block = bloque)
    }

    fun abrir(pantalla: Pantalla) {
        pila.add(pantalla)
    }

    fun volver() {
        pila.removeLastOrNull()
    }

    fun alChat() = pila.clear()

    /** La persona está mirando el chat: con sesión, sin nada abierto encima y con la app en pantalla. */
    val enChat: Boolean
        get() = sesion != null && pila.isEmpty() && enPantalla

    /** La app está en pantalla (MainActivity entre onResume y onPause). */
    @Volatile var enPantalla = false

    /** Tocar la notificación de avisos nuevos abre el historial, venga de donde venga. */
    fun abrirHistorial() {
        if (sesion == null) return
        pila.clear()
        pila.add(Pantalla.Historial)
    }

    /** Vuelve a leer a la persona: los avisos nuevos, el perfil y el token del chat, que dura 30 días. */
    suspend fun refrescar() {
        if (sesion == null) return
        try {
            guardar(api.get("/app/yo"))
        } catch (e: ApiError) {
            if (e.status == 401) olvidar()
        }
    }

    fun refrescarEnFondo() {
        scope.launch { refrescar() }
    }

    /** Al volver a la app: el token del chat y los avisos nuevos al día, y el push por si activó las notificaciones. */
    fun alVolver() {
        refrescarEnFondo()
        registrarPush()
    }

    /**
     * Alguien nuevo empieza a hablar con Chamba sin escribir nada: una sesión sin número, con el país de su SIM (o de la
     * red, o del idioma del teléfono). Si no es uno de Latinoamérica, Chamba le pregunta dónde busca.
     */
    suspend fun empezar() {
        abrirSesion(api.post("/app/empezar", JSONObject().put("pais", pais()), conSesion = false))
    }

    /**
     * Entra con el token del link que manda Chamba por WhatsApp, con la búsqueda que ya tenía. Si había otra sesión, la
     * reemplaza; si era una sin número, el backend la borra.
     */
    suspend fun canjear(token: String) {
        abrirSesion(api.post("/app/canjear", JSONObject().put("token", token)))
    }

    private fun pais(): String {
        val tel = app.getSystemService(TelephonyManager::class.java)
        return listOf(tel?.simCountryIso, tel?.networkCountryIso, Locale.getDefault().country)
            .firstOrNull { !it.isNullOrBlank() }.orEmpty().uppercase()
    }

    private fun abrirSesion(r: JSONObject) {
        val nueva = r.texto("sesion") ?: throw ApiError(500, "Algo falló. Inténtalo de nuevo en un rato.")
        cerrarChat()
        pila.clear()
        pushEnviado = null
        sesion = nueva
        prefs.edit().putString("sesion", nueva).apply()
        guardar(r)
        registrarPush()
    }

    /** Lo mismo desde un link que abrió la app: el error se avisa abajo. */
    fun entrar(token: String) {
        scope.launch {
            entrando = true
            try {
                canjear(token)
            } catch (e: ApiError) {
                if (e.status == 410 && yo?.telefono != null) refrescar() else avisar(e.message)
            } finally {
                entrando = false
            }
        }
    }

    suspend fun pausar(pausar: Boolean) {
        api.post("/app/pausa", JSONObject().put("pausar", pausar))
        refrescar()
    }

    suspend fun salir() {
        try {
            api.post("/app/salir")
        } catch (_: ApiError) {
        }
        olvidar()
    }

    suspend fun borrar() {
        api.post("/app/borrar")
        olvidar()
    }

    /**
     * Le pasa al backend el token de FCM de este teléfono, una vez por sesión y solo con las notificaciones activadas:
     * con un dispositivo registrado, el backend manda los avisos por push y no por WhatsApp. [token] es uno nuevo que
     * dio Firebase.
     */
    fun registrarPush(token: String? = null) {
        scope.launch {
            if (sesion == null || !Push.activas(app)) return@launch
            val t = token ?: Push.token() ?: return@launch
            if (t == pushEnviado) return@launch
            pushEnviado = t
            try {
                api.post("/app/push", JSONObject().put("token", t).put("plataforma", "android"))
            } catch (_: ApiError) {
                pushEnviado = null
            }
        }
    }

    /** El chat dijo que su credencial ya no sirve: token nuevo y chat nuevo, como mucho una vez por minuto. */
    fun renovarChat() {
        if (SystemClock.elapsedRealtime() - chatCreado < 60_000) return
        venceChat = null
        refrescarEnFondo()
    }

    private fun guardar(json: JSONObject) {
        json.remove("sesion")
        yo = Yo(json)
        prefs.edit().putString("yo", json.toString()).apply()
        actualizarChat()
    }

    /**
     * Rehace el chat si no hay uno o si su token está por vencer: un token nuevo de la misma persona sigue la misma
     * conversación (vatio.ai/docs/authentication/sessions). Si no, se queda el que hay y solo se pasa a la conversación
     * más nueva, si Vatio empezó otra (lo hace cuando Chamba escribe después de 8 horas sin mensajes).
     */
    private fun actualizarChat() {
        val persona = yo
        val token = persona?.tokenChat ?: return cerrarChat()
        val ahora = Instant.now()
        chat?.let { actual ->
            if (venceChat?.isAfter(ahora.plus(Duration.ofHours(1))) == true) return alcanzarUltima(actual, token)
        }
        // Uno guardado que ya venció no sirve para abrir el chat: se espera el que trae /app/yo.
        if (persona.venceChat?.isBefore(ahora) == true) return
        chat?.close()
        // `PACED`: Chamba espera a que la persona deje de escribir antes de contestar, y si escribe de nuevo mientras
        // contesta, rehace la respuesta leyendo todo. Con `STREAM` contestaba cada mensaje por separado y las
        // respuestas se cruzaban. Las respuestas siguen saliendo enteras (`split_replies: false` en Vatio).
        val nuevo = VatioChat(vatio, visitorToken = token, replyStyle = ReplyStyle.PACED)
        chat = nuevo
        venceChat = persona.venceChat
        chatCreado = SystemClock.elapsedRealtime()
        scope.launch {
            abriendoChat = true
            try {
                // Vatio la identifica al listarla con el token: `open` no lo hace, y antes quedaba con el token vencido.
                val ultima = try { vatio.conversations(token).firstOrNull() } catch (_: VatioException) { null }
                if (ultima != null) nuevo.open(ultima) else if (nuevo.canResume) nuevo.resume()
            } catch (_: VatioException) {
            } finally {
                abriendoChat = false
            }
        }
    }

    private fun alcanzarUltima(actual: VatioChat, token: String) {
        if (abriendoChat) return
        scope.launch {
            try {
                val ultima = vatio.conversations(token).firstOrNull() ?: return@launch
                if (ultima.id == actual.conversationId || chat !== actual || abriendoChat) return@launch
                abriendoChat = true
                try {
                    actual.open(ultima)
                } finally {
                    abriendoChat = false
                }
            } catch (_: VatioException) {
            }
        }
    }

    private fun cerrarChat() {
        chat?.close()
        chat = null
        venceChat = null
    }

    private fun olvidar() {
        cerrarChat()
        pila.clear()
        pushEnviado = null
        sesion = null
        yo = null
        prefs.edit().remove("sesion").remove("yo").apply()
    }

    /**
     * Quien instala desde el link de la tienda que le da la landing trae su token de entrada en el referrer: se canjea
     * al primer arranque y entra sin volver a WhatsApp.
     */
    private suspend fun leerReferrer() {
        val referrer = withTimeoutOrNull(5_000) { referrer() } ?: return
        // Si abrió la app con el link de entrada, ese ya está entrando.
        if (sesion == null && !entrando) tokenDe(referrer)?.let(::entrar)
    }

    private suspend fun referrer(): String? = suspendCancellableCoroutine { c ->
        val cliente = InstallReferrerClient.newBuilder(app).build()
        fun fin(texto: String?) {
            runCatching { cliente.endConnection() }
            if (c.isActive) c.resume(texto)
        }
        try {
            cliente.startConnection(object : InstallReferrerStateListener {
                override fun onInstallReferrerSetupFinished(codigo: Int) = fin(
                    if (codigo == InstallReferrerClient.InstallReferrerResponse.OK) {
                        runCatching { cliente.installReferrer.installReferrer }.getOrNull()
                    } else {
                        null
                    },
                )

                override fun onInstallReferrerServiceDisconnected() = fin(null)
            })
        } catch (_: RuntimeException) {
            fin(null)
        }
    }
}
