package com.holachamba.app

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Un aviso del historial (GET /app/avisos). */
private data class Aviso(
    val id: String,
    val cargo: String,
    val empresa: String?,
    val lugar: String?,
    val modalidad: String?,
    val sueldo: String?,
    val publicadoHace: String?,
    val portal: String?,
    val url: String,
    val descripcion: String,
    val nuevo: Boolean,
    val util: Boolean?,
    val postulo: Boolean,
) {
    constructor(j: JSONObject) : this(
        id = j.optString("id"),
        cargo = j.texto("cargo").orEmpty(),
        empresa = j.texto("empresa"),
        lugar = j.texto("lugar"),
        modalidad = j.texto("modalidad"),
        sueldo = j.texto("sueldo"),
        publicadoHace = j.texto("publicado_hace"),
        portal = j.texto("portal"),
        url = j.texto("url").orEmpty(),
        descripcion = j.texto("descripcion") ?: j.texto("extracto").orEmpty(),
        nuevo = j.optBoolean("nuevo"),
        util = if (j.isNull("util")) null else j.optBoolean("util"),
        postulo = j.optBoolean("postulo"),
    )
}

private val modalidades = mapOf("hibrido" to "Híbrido", "remoto" to "Remoto")

private val motivos = listOf(
    "Piden experiencia que no tengo",
    "Queda lejos",
    "No es lo que estudié",
    "El sueldo es bajo",
    "El horario no me sirve",
)

/**
 * El historial de avisos: lo que Chamba encontró para la persona, los más nuevos primero. Desde aquí los abre, dice si
 * le sirven (con el motivo, si no) y si ya postuló. Se abre desde el maletín o al tocar la notificación de avisos nuevos.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Historial(estado: Estado) {
    val scope = rememberCoroutineScope()
    val contexto = LocalContext.current
    var avisos by remember { mutableStateOf<List<Aviso>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var recargando by remember { mutableStateOf(false) }
    var detalle by remember { mutableStateOf<Aviso?>(null) }
    var porQueNo by remember { mutableStateOf<Aviso?>(null) }

    suspend fun cargar() {
        try {
            val lista = estado.api.get("/app/avisos").optJSONArray("avisos")
            avisos = List(lista?.length() ?: 0) { Aviso(lista!!.getJSONObject(it)) }
            error = null
            // Alguien a quien un aviso ya le sirvió (también si se lo dijo a Chamba en el chat) es quien puede reseñar.
            if (avisos?.any { it.util == true } == true) scope.launch { pedirResenaSiToca(contexto) }
            // Abrir el historial los marca vistos: el maletín deja de contarlos.
            if ((estado.yo?.avisosNuevos ?: 0) > 0) estado.refrescar()
        } catch (e: ApiError) {
            error = e.message
        }
    }
    LaunchedEffect(Unit) { cargar() }

    // Se marca al tiro; si el backend no lo acepta, vuelve como estaba.
    fun opinar(aviso: Aviso, util: Boolean, postulo: Boolean? = null, motivo: String? = null) {
        val antes = avisos
        avisos = avisos?.map { if (it.id == aviso.id) it.copy(util = util, postulo = postulo ?: it.postulo) else it }
        scope.launch {
            val cuerpo = JSONObject().put("aviso_id", aviso.id).put("util", util)
            postulo?.let { cuerpo.put("postulo", it) }
            motivo?.let { cuerpo.put("motivo", it) }
            try {
                estado.api.post("/app/opinion", cuerpo)
                if (util) pedirResenaSiToca(contexto)
            } catch (e: ApiError) {
                avisos = antes
                estado.avisar(e.message)
            }
        }
    }

    // La barra toma color cuando el contenido pasa por debajo, como en las apps de Android.
    val barra = TopAppBarDefaults.pinnedScrollBehavior()
    Scaffold(
        Modifier.nestedScroll(barra.nestedScrollConnection),
        topBar = { TopAppBar(title = { Text("Historial de avisos") }, navigationIcon = { Volver(estado::volver) }, scrollBehavior = barra) },
        snackbarHost = { SnackbarHost(LocalAvisos.current) },
    ) { relleno ->
        PullToRefreshBox(
            isRefreshing = recargando,
            onRefresh = {
                scope.launch {
                    recargando = true
                    cargar()
                    recargando = false
                }
            },
            modifier = Modifier.padding(relleno).fillMaxSize(),
        ) {
            val lista = avisos
            LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (lista == null && error == null) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                    }
                } else if (lista.isNullOrEmpty()) {
                    item {
                        Text(
                            error ?: if (estado.yo?.perfil == null) {
                                "Cuando le cuentes a Chamba qué buscas, aquí van a quedar los avisos que te encuentre."
                            } else {
                                "Todavía no hay avisos para ti. Chamba revisa los portales cada hora y te avisa apenas aparezca uno."
                            },
                            Modifier.padding(4.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                } else {
                    val nuevos = lista.count { it.nuevo }
                    if (nuevos > 0) {
                        item {
                            Text(
                                if (nuevos == 1) "Tienes 1 aviso nuevo." else "Tienes $nuevos avisos nuevos.",
                                Modifier.padding(horizontal = 4.dp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    items(lista, key = { it.id }) { a ->
                        Tarjeta(
                            a,
                            alAbrir = { detalle = a },
                            alMeSirve = { opinar(a, util = true) },
                            alNoMeSirve = { porQueNo = a },
                            alPostular = { opinar(a, util = true, postulo = true) },
                        )
                    }
                }
            }
        }
    }

    detalle?.let { Detalle(it) { detalle = null } }
    porQueNo?.let { a ->
        PorQueNo(
            alElegir = { motivo ->
                porQueNo = null
                opinar(a, util = false, motivo = motivo.ifBlank { null })
            },
            alCerrar = { porQueNo = null },
        )
    }
}

@Composable
private fun Tarjeta(a: Aviso, alAbrir: () -> Unit, alMeSirve: () -> Unit, alNoMeSirve: () -> Unit, alPostular: () -> Unit) {
    val abrir = LocalUriHandler.current
    val t = MaterialTheme.typography
    val c = MaterialTheme.colorScheme
    val lugar = listOfNotNull(a.empresa, a.lugar, modalidades[a.modalidad]).joinToString(" · ")
    val publicado = listOfNotNull("Publicado", a.publicadoHace, a.portal?.let { "en $it" }).joinToString(" ")
    Card(
        onClick = alAbrir,
        colors = CardDefaults.cardColors(containerColor = c.tarjeta),
        border = BorderStroke(1.dp, c.outlineVariant),
    ) {
        Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 14.dp, bottom = 8.dp)) {
            if (a.nuevo) {
                Text(
                    "Nuevo",
                    Modifier
                        .padding(bottom = 8.dp)
                        .background(Marca.amarillo, RoundedCornerShape(6.dp))
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                    color = Marca.tinta,
                    style = t.labelSmall,
                    fontWeight = FontWeight.Bold,
                )
            }
            Text(a.cargo, Modifier.padding(end = 8.dp), style = t.titleMedium, fontWeight = FontWeight.Bold)
            if (lugar.isNotEmpty()) Text(lugar, Modifier.padding(top = 4.dp), style = t.bodyMedium, color = c.onSurfaceVariant)
            a.sueldo?.let { Text(it, Modifier.padding(top = 4.dp), style = t.bodyMedium) }
            Text(publicado, Modifier.padding(top = 4.dp), style = t.bodySmall, color = c.onSurfaceVariant)
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Button(
                    onClick = { abrir.openUri(a.url) },
                    colors = ButtonDefaults.buttonColors(containerColor = Marca.amarillo, contentColor = Marca.tinta),
                ) { Text("Ver y postular") }
                Spacer(Modifier.weight(1f))
                IconToggleButton(checked = a.util == true, onCheckedChange = { alMeSirve() }) {
                    Icon(painterResource(if (a.util == true) R.drawable.ic_thumb_up_lleno else R.drawable.ic_thumb_up), "Me sirve")
                }
                IconToggleButton(checked = a.util == false, onCheckedChange = { alNoMeSirve() }) {
                    Icon(painterResource(if (a.util == false) R.drawable.ic_thumb_down_lleno else R.drawable.ic_thumb_down), "No me sirve")
                }
            }
            if (a.util == true) {
                if (a.postulo) {
                    Text("Postulaste. ¡Éxito!", Modifier.padding(top = 4.dp, bottom = 8.dp), style = t.bodySmall, color = c.onSurfaceVariant)
                } else {
                    TextButton(onClick = alPostular, contentPadding = PaddingValues(horizontal = 0.dp)) {
                        Icon(painterResource(R.drawable.ic_check_circle), null, Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Ya postulé")
                    }
                }
            }
        }
    }
}

/** El aviso completo, en una hoja que sube desde abajo. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Detalle(a: Aviso, alCerrar: () -> Unit) {
    val abrir = LocalUriHandler.current
    val colorLink = MaterialTheme.colorScheme.link
    ModalBottomSheet(onDismissRequest = alCerrar) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 32.dp)) {
            Text(a.cargo, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text(
                listOfNotNull(a.empresa, a.lugar).joinToString(" · "),
                Modifier.padding(top = 8.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                remember(a.descripcion, colorLink) { textoChamba(a.descripcion, colorLink) },
                Modifier.padding(top = 16.dp),
                style = MaterialTheme.typography.bodyMedium,
            )
            Button(
                onClick = { abrir.openUri(a.url) },
                modifier = Modifier.fillMaxWidth().padding(top = 20.dp).height(52.dp),
            ) { Text("Postular en ${a.portal ?: "el portal"}") }
        }
    }
}

/** Por qué no le sirve: un motivo rápido o con sus palabras. Chamba lo usa para afinar la búsqueda. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PorQueNo(alElegir: (String) -> Unit, alCerrar: () -> Unit) {
    var otro by rememberSaveable { mutableStateOf("") }
    ModalBottomSheet(onDismissRequest = alCerrar) {
        Column(Modifier.padding(start = 24.dp, end = 24.dp, bottom = 24.dp)) {
            Text("¿Por qué no te sirve?", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text(
                "Con esto Chamba afina lo que te manda.",
                Modifier.padding(top = 6.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            FlowRow(
                Modifier.padding(top = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (m in motivos) SuggestionChip(onClick = { alElegir(m) }, label = { Text(m) })
            }
            OutlinedTextField(
                value = otro,
                onValueChange = { if (it.length <= 300) otro = it },
                modifier = Modifier.fillMaxWidth().padding(top = 16.dp),
                placeholder = { Text("Otro motivo") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { alElegir(otro.trim()) }),
            )
            Button(onClick = { alElegir(otro.trim()) }, Modifier.fillMaxWidth().padding(top = 12.dp)) { Text("Listo") }
        }
    }
}
