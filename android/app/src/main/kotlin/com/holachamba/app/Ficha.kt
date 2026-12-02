package com.holachamba.app

import android.Manifest
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import org.json.JSONObject
import java.io.File

/**
 * La ficha de Chamba, como la info de un contacto en WhatsApp: compartirla, tu búsqueda, las notificaciones, pausar la
 * búsqueda, cómo funciona y la cuenta (cerrar sesión y borrar los datos). Se abre tocando el encabezado del chat.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Ficha(estado: Estado) {
    val abrir = LocalUriHandler.current
    val compartir = rememberCompartir(estado)
    var borrar by remember { mutableStateOf(false) }
    val yo = estado.yo

    // La barra toma color cuando el contenido pasa por debajo, como en las apps de Android.
    val barra = TopAppBarDefaults.pinnedScrollBehavior()
    Scaffold(
        Modifier.nestedScroll(barra.nestedScrollConnection),
        topBar = { TopAppBar(title = {}, navigationIcon = { Volver(estado::volver) }, scrollBehavior = barra) },
        snackbarHost = { SnackbarHost(LocalAvisos.current) },
    ) { relleno ->
        Column(
            Modifier
                .padding(relleno)
                .verticalScroll(rememberScrollState())
                .padding(start = 16.dp, end = 16.dp, bottom = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            AvatarChamba(88.dp)
            Text(
                "Chamba",
                Modifier.padding(top = 14.dp),
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.ExtraBold,
            )
            Text(
                "Un agente de IA que busca trabajo por ti",
                Modifier.padding(top = 4.dp),
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(24.dp))
            // La invitación a compartir va en el amarillo de la marca, de día y de noche.
            Surface(color = Marca.amarillo, contentColor = Marca.tinta, shape = RoundedCornerShape(24.dp)) {
                Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 20.dp)) {
                    Text(
                        "¿Conoces a alguien que busca trabajo?",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        "Compártele Chamba: es gratis y le avisa apenas aparece un aviso que le sirve.",
                        Modifier.padding(top = 6.dp),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Button(
                        onClick = compartir,
                        modifier = Modifier.fillMaxWidth().padding(top = 14.dp).height(48.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Marca.tinta, contentColor = Color.White),
                    ) {
                        Icon(painterResource(R.drawable.ic_share), null, Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("Compartir")
                    }
                }
            }
            Spacer(Modifier.height(20.dp))
            Grupo {
                Fila(
                    R.drawable.ic_manage_search,
                    "Tu búsqueda",
                    if (yo?.perfil == null) "Cuéntale a Chamba qué buscas" else null,
                    flecha = true,
                ) { estado.abrir(Pantalla.Busqueda) }
                Notificaciones(estado)
                yo?.avisosActivos?.let { BusquedaActiva(estado, it) }
            }
            Spacer(Modifier.height(16.dp))
            Grupo {
                Fila(R.drawable.ic_help, "Cómo funciona") { abrir.openUri("https://holachamba.com/como-funciona") }
                Fila(R.drawable.ic_description, "Términos y privacidad") { abrir.openUri("https://holachamba.com/terminos") }
            }
            Spacer(Modifier.height(16.dp))
            Grupo {
                // Sin número no hay cómo volver a entrar: solo queda borrar los datos.
                yo?.telefono?.let { Fila(R.drawable.ic_logout, "Cerrar sesión", it) { estado.enFondo { estado.salir() } } }
                Fila(R.drawable.ic_delete, "Borrar mis datos", color = MaterialTheme.colorScheme.error) { borrar = true }
            }
        }
    }

    if (borrar) {
        AlertDialog(
            onDismissRequest = { borrar = false },
            title = { Text("¿Borrar tus datos?") },
            text = { Text("Se borra tu perfil y los avisos que te mandamos, y se cierra tu sesión. No se puede deshacer.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        borrar = false
                        estado.enFondo {
                            try {
                                estado.borrar()
                            } catch (e: ApiError) {
                                estado.avisar(e.message)
                            }
                        }
                    },
                ) { Text("Borrar", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { borrar = false }) { Text("Cancelar") } },
        )
    }
}

/** Un grupo de opciones en una tarjeta, como en los ajustes. */
@Composable
private fun Grupo(contenido: @Composable ColumnScope.() -> Unit) {
    Surface(Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.tarjeta, shape = RoundedCornerShape(20.dp)) {
        Column(content = contenido)
    }
}

private val sinFondo @Composable get() = ListItemDefaults.colors(containerColor = Color.Transparent)

@Composable
private fun Fila(
    icono: Int,
    titulo: String,
    detalle: String? = null,
    color: Color = Color.Unspecified,
    flecha: Boolean = false,
    alTocar: () -> Unit,
) {
    ListItem(
        headlineContent = { Text(titulo, color = color) },
        modifier = Modifier.clickable(onClick = alTocar),
        supportingContent = detalle?.let { { Text(it) } },
        leadingContent = { Icon(painterResource(icono), null, tint = if (color == Color.Unspecified) MaterialTheme.colorScheme.onSurfaceVariant else color) },
        trailingContent = if (flecha) {
            { Icon(painterResource(R.drawable.ic_chevron_right), null) }
        } else {
            null
        },
        colors = sinFondo,
    )
}

/**
 * Si el teléfono deja que Chamba mande notificaciones, y un botón para activarlas si no: sin ellas no le llegan los
 * avisos nuevos. Se vuelve a mirar al volver de los ajustes del teléfono.
 */
@Composable
private fun Notificaciones(estado: Estado) {
    val contexto = LocalContext.current
    var activas by remember { mutableStateOf(Push.activas(contexto)) }
    LifecycleResumeEffect(Unit) {
        activas = Push.activas(contexto)
        onPauseOrDispose {}
    }
    fun ajustes() = contexto.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, contexto.packageName),
    )
    // Si nunca se pidió, el teléfono pregunta; si ya dijo que no, solo se activan en los ajustes del teléfono.
    val pedir = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) {
            activas = true
            estado.registrarPush()
        } else {
            ajustes()
        }
    }
    val sinPermiso = Build.VERSION.SDK_INT >= 33 &&
        ContextCompat.checkSelfPermission(contexto, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ListItem(
        headlineContent = { Text("Notificaciones") },
        supportingContent = {
            Text(if (activas) "Activadas: te llegan los avisos nuevos" else "Desactivadas: actívalas para que te lleguen los avisos nuevos")
        },
        leadingContent = {
            Icon(
                painterResource(if (activas) R.drawable.ic_notifications_active else R.drawable.ic_notifications_off),
                null,
                tint = if (activas) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error,
            )
        },
        trailingContent = if (activas) {
            null
        } else {
            {
                Button(
                    onClick = { if (sinPermiso) pedir.launch(Manifest.permission.POST_NOTIFICATIONS) else ajustes() },
                    contentPadding = PaddingValues(horizontal = 16.dp),
                ) { Text("Activar") }
            }
        },
        colors = sinFondo,
    )
}

/** Pausar o reanudar la búsqueda. El switch cambia al tiro y vuelve si el backend no pudo. */
@Composable
private fun BusquedaActiva(estado: Estado, activos: Boolean) {
    var cambiando by remember { mutableStateOf<Boolean?>(null) }
    val valor = cambiando ?: activos
    ListItem(
        headlineContent = { Text("Búsqueda activa") },
        modifier = Modifier.toggleable(valor, enabled = cambiando == null, role = Role.Switch) { nuevo ->
            cambiando = nuevo
            estado.enFondo {
                try {
                    estado.pausar(!nuevo)
                } catch (e: ApiError) {
                    estado.avisar(e.message)
                } finally {
                    cambiando = null
                }
            }
        },
        supportingContent = { Text(if (valor) "Chamba sigue buscando avisos para ti" else "En pausa: Chamba no está buscando") },
        leadingContent = { Icon(painterResource(R.drawable.ic_travel_explore), null, tint = MaterialTheme.colorScheme.onSurfaceVariant) },
        trailingContent = { Switch(checked = valor, onCheckedChange = null) },
        colors = sinFondo,
    )
}

/**
 * Comparte Chamba con la hoja de compartir de Android: el texto con el link de la persona (holachamba.com/i/<ref>, que
 * la landing lleva a la portada con UTM, para contar las visitas que trae cada una) y la tarjeta de Chamba
 * (brand/compartir.html). Queda anotado en el backend si la mandó y por qué app.
 */
@Composable
private fun rememberCompartir(estado: Estado): () -> Unit {
    val contexto = LocalContext.current
    fun anotar(resultado: String, app: String? = null) = estado.enFondo {
        try {
            estado.api.post("/app/compartir", JSONObject().put("resultado", resultado).apply { app?.let { put("app", it) } })
        } catch (_: ApiError) {
        }
    }
    val hoja = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val app = Compartido.elegida
        anotar(if (app != null) "enviada" else "cancelada", app)
    }
    return {
        val ref = estado.yo?.ref
        val link = if (ref == null) "https://holachamba.com" else "https://holachamba.com/i/$ref"
        val envio = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(
                Intent.EXTRA_TEXT,
                "Te recomiendo Chamba, un agente de IA que busca trabajo por ti: le cuentas qué buscas y te avisa " +
                    "cuando aparece algo. Es gratis. $link",
            )
            .putExtra(Intent.EXTRA_SUBJECT, "Chamba busca trabajo por ti")
        tarjeta(contexto)?.let { uri ->
            envio.setType("image/png").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            envio.clipData = ClipData.newRawUri(null, uri)
        }
        Compartido.elegida = null
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val aviso = PendingIntent.getBroadcast(contexto, 0, Intent(contexto, Compartido::class.java), mutable or PendingIntent.FLAG_UPDATE_CURRENT)
        try {
            hoja.launch(Intent.createChooser(envio, null, aviso.intentSender))
        } catch (_: ActivityNotFoundException) {
            anotar("no_disponible")
        }
    }
}

/** La tarjeta para compartir, copiada a la caché para pasársela a la otra app. */
private fun tarjeta(contexto: Context): Uri? = runCatching {
    val archivo = File(contexto.cacheDir, "archivos/Chamba.png")
    archivo.parentFile?.mkdirs()
    contexto.resources.openRawResource(R.raw.compartir).use { origen -> archivo.outputStream().use { origen.copyTo(it) } }
    FileProvider.getUriForFile(contexto, "${contexto.packageName}.archivos", archivo)
}.getOrNull()

/** Android avisa aquí la app que eligió la persona en la hoja de compartir. */
class Compartido : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        elegida = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_CHOSEN_COMPONENT, ComponentName::class.java)?.packageName
    }

    companion object {
        @Volatile var elegida: String? = null
    }
}
