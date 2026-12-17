package com.holachamba.app

import ai.vatio.VatioAttachment
import ai.vatio.VatioChat
import ai.vatio.VatioException
import ai.vatio.VatioMessage
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.StartOffset
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.SuggestionChipDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val SALUDO =
    "¡Hola! Soy Chamba, busco trabajo por ti. Cuéntame qué estudias o qué te gustaría hacer, si es tu primer " +
        "trabajo, qué tipo de trabajo buscas y dónde, y te aviso cuando aparezca algo que te sirva. Si tienes tu CV, " +
        "mándamelo con el +."

private val sugerencias = listOf(
    "Busco mi primer trabajo",
    "Busco una práctica",
    "Busco algo part-time mientras estudio",
    "¿Cómo funciona?",
)

private const val SALUDO_DE_VUELTA =
    "¡Hola de nuevo! Tu búsqueda sigue guardada, así que no tienes que contarme nada otra vez. Tus avisos están en " +
        "el maletín, arriba a la derecha, y te escribo aquí apenas aparezca algo nuevo."

private val sugerenciasDeVuelta = listOf("¿Hay avisos nuevos?", "Quiero cambiar mi búsqueda")

/**
 * La conversación con Chamba, el agente de Vatio. Lo que le cuenta queda como su perfil, igual que por WhatsApp: el
 * token del chat lleva su número. Como en WhatsApp, tocar el encabezado abre la ficha de Chamba, y el maletín, el
 * historial de avisos.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Chat(estado: Estado, modifier: Modifier = Modifier) {
    val chat = estado.chat
    val escribiendo = chat?.isTyping?.collectAsStateWithLifecycle()?.value == true
    val nuevos = estado.yo?.avisosNuevos ?: 0
    Scaffold(
        modifier,
        topBar = {
            TopAppBar(
                title = {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(MaterialTheme.shapes.medium)
                            .clickable(onClickLabel = "ver tu búsqueda") { estado.abrir(Pantalla.Ficha) }
                            .padding(4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        AvatarChamba(40.dp)
                        Spacer(Modifier.width(12.dp))
                        Column {
                            Text("Chamba", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                            Text(
                                if (escribiendo) "escribiendo…" else "toca aquí para ver tu búsqueda",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                actions = {
                    IconButton(onClick = { estado.abrir(Pantalla.Historial) }) {
                        BadgedBox(
                            badge = {
                                if (nuevos > 0) Badge(containerColor = Marca.amarillo, contentColor = Marca.tinta) { Text("$nuevos") }
                            },
                        ) {
                            Icon(
                                painterResource(R.drawable.ic_work),
                                contentDescription = if (nuevos > 0) "Historial de avisos: $nuevos nuevos" else "Historial de avisos",
                            )
                        }
                    }
                },
            )
        },
        bottomBar = { if (chat != null) Redactor(chat, estado) },
        snackbarHost = { SnackbarHost(LocalAvisos.current) },
        containerColor = MaterialTheme.colorScheme.fondoChat,
        // El fondo del chat coincide con surfaceVariant, y Material le pondría el texto apagado.
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) { relleno ->
        if (chat == null) {
            Box(Modifier.fillMaxSize().padding(relleno).padding(24.dp), contentAlignment = Alignment.Center) {
                Text("El chat no está disponible en este momento.", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else {
            Conversacion(chat, estado, relleno)
        }
    }
}

@Composable
private fun Conversacion(chat: VatioChat, estado: Estado, relleno: PaddingValues) {
    val mensajes by chat.messages.collectAsStateWithLifecycle()
    val preparando by chat.isTyping.collectAsStateWithLifecycle()
    // Las respuestas llegan de a una burbuja, y Chamba lee antes de escribir (Ritmo).
    val ritmo = remember(chat) { Ritmo() }
    LaunchedEffect(ritmo) { ritmo.seguir(chat.messages) }
    val escribiendo = preparando && !ritmo.leyendo || ritmo.escribiendo
    // Cuando Chamba responde, el perfil o los avisos pueden haber cambiado: se vuelve a leer a la persona.
    LaunchedEffect(chat) {
        var vistas = -1
        chat.messages.collect { lista ->
            val respuestas = lista.count { !it.isFromVisitor && !it.isPending }
            if (vistas >= 0 && respuestas > vistas) estado.refrescarEnFondo()
            vistas = respuestas
        }
    }
    // La credencial del chat venció: un token nuevo y un chat nuevo, que sigue la misma conversación.
    LaunchedEffect(chat) {
        chat.lastError.collect { e -> if (e != null && (e.code == "subscription_rejected" || e.status == 401)) estado.renovarChat() }
    }

    if (mensajes.isEmpty()) {
        if (!estado.abriendoChat) Saludo(chat, estado, relleno)
        return
    }
    val lista = rememberLazyListState()
    // Lo nuevo aparece abajo: se baja si estaba leyendo lo último o si lo mandó la persona.
    val ultimo = mensajes.last()
    LaunchedEffect(ultimo.id, escribiendo, ritmo.aparecidas) {
        if (lista.firstVisibleItemIndex <= 1 || ultimo.isFromVisitor) lista.animateScrollToItem(0)
    }
    val mostrados = mensajes.filter { ritmo.visibles(it) != 0 }
    var avisoAbierto by rememberSaveable { mutableStateOf<String?>(null) }
    val sistema = LocalUriHandler.current
    val enChat = remember(sistema) {
        object : UriHandler {
            override fun openUri(uri: String) {
                val token = tokenDeAviso(uri)
                if (token != null) avisoAbierto = token else sistema.openUri(uri)
            }
        }
    }
    CompositionLocalProvider(LocalUriHandler provides enChat) {
        LazyColumn(
            Modifier.fillMaxSize(),
            state = lista,
            reverseLayout = true,
            contentPadding = PaddingValues(
                start = 10.dp,
                end = 10.dp,
                top = relleno.calculateTopPadding() + 8.dp,
                bottom = relleno.calculateBottomPadding() + 8.dp,
            ),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (escribiendo) item(key = "escribiendo") { Escribiendo() }
            items(mostrados.asReversed(), key = { it.id }) { m ->
                Mensaje(m, ritmo.visibles(m), alAbrirAviso = { avisoAbierto = it }, alPostular = sistema::openUri)
            }
        }
    }
    avisoAbierto?.let { DetalleDeLink(estado, it) { avisoAbierto = null } }
}

/** Sin mensajes: el saludo de Chamba y algunas formas de empezar. */
@Composable
private fun Saludo(chat: VatioChat, estado: Estado, relleno: PaddingValues) {
    Column(
        Modifier
            .fillMaxSize()
            .padding(relleno)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 10.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        val deVuelta = estado.yo?.perfil != null
        Burbuja(mia = false) { TextoBurbuja(if (deVuelta) SALUDO_DE_VUELTA else SALUDO) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (deVuelta) {
                SuggestionChip(
                    onClick = { estado.abrir(Pantalla.Historial) },
                    label = { Text("Ver mis avisos") },
                    colors = SuggestionChipDefaults.suggestionChipColors(containerColor = MaterialTheme.colorScheme.burbujaChamba),
                )
            }
            for (s in if (deVuelta) sugerenciasDeVuelta else sugerencias) {
                SuggestionChip(
                    onClick = {
                        estado.enFondo {
                            try {
                                chat.send(s)
                            } catch (_: VatioException) {
                                estado.avisar("No pudimos mandar tu mensaje. Inténtalo de nuevo.")
                            }
                        }
                    },
                    label = { Text(s) },
                    colors = SuggestionChipDefaults.suggestionChipColors(containerColor = MaterialTheme.colorScheme.burbujaChamba),
                )
            }
        }
    }
}

/**
 * Una burbuja: las propias a la derecha, las de Chamba a la izquierda, con la punta hacia quien habla. Si un mensaje se
 * ve en varias burbujas, solo la última lleva la punta.
 */
@Composable
private fun Burbuja(
    mia: Boolean,
    pendiente: Boolean = false,
    conFoto: Boolean = false,
    punta: Boolean = true,
    contenido: @Composable ColumnScope.() -> Unit,
) {
    val colores = MaterialTheme.colorScheme
    val forma = RoundedCornerShape(
        topStart = 16.dp,
        topEnd = 16.dp,
        bottomStart = if (mia || !punta) 16.dp else 4.dp,
        bottomEnd = if (mia && punta) 4.dp else 16.dp,
    )
    Box(Modifier.fillMaxWidth(), contentAlignment = if (mia) Alignment.CenterEnd else Alignment.CenterStart) {
        Column(
            Modifier
                .fillMaxWidth(0.82f)
                .wrapContentWidth(if (mia) Alignment.End else Alignment.Start)
                .alpha(if (pendiente) 0.6f else 1f)
                .clip(forma)
                .background(if (mia) colores.burbujaPropia else colores.burbujaChamba)
                .padding(if (conFoto) 4.dp else 0.dp),
            content = contenido,
        )
    }
}

@Composable
private fun TextoBurbuja(texto: String) {
    val colorLink = MaterialTheme.colorScheme.link
    val anotado = remember(texto, colorLink) { textoChamba(texto, colorLink) }
    SelectionContainer {
        Text(anotado, Modifier.padding(horizontal = 14.dp, vertical = 9.dp), style = MaterialTheme.typography.bodyLarge)
    }
}

/**
 * Un mensaje. Con adjuntos, el contenido puede ser solo un rótulo ("Image", "Audio"): se dibuja el adjunto en su lugar.
 * Una nota de voz pasa a tener su transcripción, que va debajo. Los links que Chamba manda como botones van al pie.
 *
 * Las respuestas de Chamba se ven como varias burbujas seguidas, una por párrafo, como cuando alguien escribe varios
 * mensajes en WhatsApp, y van apareciendo de a una (Ritmo): en la app no cuesta, y por WhatsApp siguen saliendo como
 * uno solo (lo que se paga es cada mensaje que sale por WhatsApp). Los adjuntos van en la primera burbuja y los botones
 * en la última. [hasta]: las burbujas que ya llegaron; null, todas.
 */
@Composable
private fun Mensaje(m: VatioMessage, hasta: Int?, alAbrirAviso: (String) -> Unit, alPostular: (String) -> Unit) {
    val abrir = LocalUriHandler.current
    val botones = if (m.isFromVisitor) emptyList() else m.buttons.filter { it.type == "url" }
    val partes = remember(m) { Ritmo.partes(m) }
    val avisos = remember(m) {
        partes.mapIndexed { i, parte ->
            val libre = !m.isFromVisitor && (i > 0 || m.attachments.isEmpty()) && (i < partes.lastIndex || botones.isEmpty())
            if (libre) AvisoEnChat.desde(parte) else null
        }
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        partes.take(hasta ?: partes.size).forEachIndexed { i, parte ->
            val adjuntos = if (i == 0) m.attachments else emptyList()
            val ultima = i == partes.lastIndex
            val aviso = avisos[i]
            if (aviso != null) {
                TarjetaAviso(aviso, alAbrir = { alAbrirAviso(aviso.token) }, alPostular = { alPostular(aviso.link) })
                return@forEachIndexed
            }
            Burbuja(m.isFromVisitor, m.isPending, adjuntos.any { it.kind == VatioAttachment.Kind.IMAGE }, punta = ultima) {
                for (a in adjuntos) Adjunto(a)
                if (parte.isNotBlank()) {
                    TextoBurbuja(parte)
                } else if (adjuntos.isEmpty()) {
                    Text("Archivo", Modifier.padding(horizontal = 14.dp, vertical = 9.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (ultima) {
                    for (b in botones) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        TextButton(onClick = { abrir.openUri(b.url) }, Modifier.fillMaxWidth()) { Text(b.title) }
                    }
                }
            }
        }
    }
}

/** Una foto, una nota de voz o un documento dentro de una burbuja. */
@Composable
private fun Adjunto(a: VatioAttachment) {
    val abrir = LocalUriHandler.current
    val url = a.url
    if (a.kind == VatioAttachment.Kind.IMAGE && url != null) {
        FotoRemota(a.id, url, Modifier.clip(RoundedCornerShape(12.dp)).clickable(onClickLabel = "abrir la foto") { abrir.openUri(url) })
        return
    }
    val (icono, texto) = when (a.kind) {
        VatioAttachment.Kind.AUDIO -> R.drawable.ic_mic to "Nota de voz"
        VatioAttachment.Kind.IMAGE -> R.drawable.ic_image to "Foto"
        VatioAttachment.Kind.VIDEO -> R.drawable.ic_image to "Video"
        VatioAttachment.Kind.FILE -> R.drawable.ic_description to a.filename
    }
    val tocable = url != null && a.kind != VatioAttachment.Kind.AUDIO
    Row(
        Modifier
            .then(if (tocable) Modifier.clickable { abrir.openUri(url) } else Modifier)
            .padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(icono), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.width(8.dp))
        Text(texto, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** Una foto del chat: la URL viene firmada, así que se baja sin la sesión. */
@Composable
private fun FotoRemota(id: Long, url: String, modifier: Modifier) {
    val api = LocalContext.current.estado.api
    val foto by produceState(fotosDelChat[id], id) {
        if (value == null) {
            value = withContext(Dispatchers.Default) { api.bajar(url)?.let { decodificar(it, 720) } }
            value?.let { fotosDelChat.put(id, it) }
        }
    }
    val f = foto
    if (f == null) {
        Box(modifier.size(240.dp, 180.dp).background(MaterialTheme.colorScheme.surfaceVariant))
    } else {
        Image(
            f,
            contentDescription = "Foto",
            modifier = modifier.width(240.dp).aspectRatio((f.width.toFloat() / f.height).coerceIn(0.5f, 2f)),
            contentScale = ContentScale.Crop,
        )
    }
}

/** Chamba está escribiendo: tres puntos que laten, como en WhatsApp. */
@Composable
private fun Escribiendo() {
    val latido = rememberInfiniteTransition(label = "escribiendo")
    Burbuja(mia = false) {
        Row(
            Modifier
                .padding(horizontal = 16.dp, vertical = 15.dp)
                .semantics { contentDescription = "Chamba está escribiendo" },
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            repeat(3) { i ->
                val brillo by latido.animateFloat(
                    initialValue = 0.3f,
                    targetValue = 1f,
                    animationSpec = infiniteRepeatable(tween(450), RepeatMode.Reverse, StartOffset(i * 150)),
                    label = "punto",
                )
                Box(Modifier.size(7.dp).alpha(brillo).background(MaterialTheme.colorScheme.onSurfaceVariant, CircleShape))
            }
        }
    }
}
