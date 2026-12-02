package com.holachamba.app

import ai.vatio.VatioChat
import ai.vatio.VatioException
import ai.vatio.VatioUpload
import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File

/** Lo que acepta Vatio por mensaje: hasta 4 archivos de hasta 8 MB. */
private const val MAX_ADJUNTOS = 4
private const val MAX_GRABACION = 5 * 60_000L

/** Un archivo listo para mandar, con su miniatura si es una foto. */
private class Pendiente(val upload: VatioUpload, val nombre: String, val miniatura: ImageBitmap?)

private class ArchivoError(mensaje: String) : Exception(mensaje)

/**
 * El redactor, como el de WhatsApp: el + manda fotos (el selector de fotos de Android, sin permisos), una foto con la
 * cámara o un documento (el CV en PDF); a la derecha, el micrófono, que se mantiene presionado para grabar una nota de
 * voz y se desliza a la izquierda para cancelar. Con algo escrito o adjunto, en su lugar va el botón de enviar. Las
 * fotos y los PDF los ve Chamba, y la nota de voz le llega transcrita.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Redactor(chat: VatioChat, estado: Estado) {
    val contexto = LocalContext.current
    val vibrar = LocalHapticFeedback.current
    val chatActual by rememberUpdatedState(chat)
    var texto by rememberSaveable { mutableStateOf("") }
    val adjuntos = remember { mutableStateListOf<Pendiente>() }
    var enviando by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    val grabadora = remember { Grabadora(contexto) }
    val listo = texto.isNotBlank() || adjuntos.isNotEmpty()

    fun agregar(uris: List<Uri>) = estado.enFondo {
        for (uri in uris) {
            if (adjuntos.size >= MAX_ADJUNTOS) {
                estado.avisar("Puedes mandar hasta 4 archivos por mensaje.")
                break
            }
            try {
                adjuntos += withContext(Dispatchers.IO) { leer(contexto, uri) }
            } catch (e: ArchivoError) {
                estado.avisar(e.message.orEmpty())
            } catch (_: Exception) {
                estado.avisar("No pudimos abrir ese archivo. Inténtalo con otro.")
            }
        }
    }

    val fotos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_ADJUNTOS)) { agregar(it) }
    val documentos = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { agregar(it) }
    var fotoCamara by rememberSaveable { mutableStateOf<String?>(null) }
    val camara = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = fotoCamara
        if (ok && uri != null) agregar(listOf(Uri.parse(uri)))
    }
    val microfono = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        estado.avisar(
            if (ok) "Listo. Mantén presionado el micrófono para grabar." else "Para mandar notas de voz, dale permiso al micrófono a Chamba en Ajustes.",
        )
    }

    fun abrirCamara() {
        val archivo = File(contexto.cacheDir, "archivos/foto-${System.currentTimeMillis()}.jpg").apply { parentFile?.mkdirs() }
        val uri = FileProvider.getUriForFile(contexto, "${contexto.packageName}.archivos", archivo)
        fotoCamara = uri.toString()
        try {
            camara.launch(uri)
        } catch (_: ActivityNotFoundException) {
            estado.avisar("Este teléfono no tiene una app de cámara.")
        }
    }

    fun enviar() {
        val mensaje = texto.trim()
        if (!listo || enviando) return
        val archivos = adjuntos.toList()
        enviando = true
        texto = ""
        adjuntos.clear()
        estado.enFondo {
            try {
                chatActual.send(mensaje, archivos.map { it.upload })
            } catch (e: VatioException) {
                // Lo que no se mandó vuelve al redactor.
                texto = mensaje
                adjuntos.addAll(archivos)
                estado.avisar(
                    if (e.code == "network_error") "No pudimos mandar tu mensaje. Revisa tu internet." else "No pudimos mandar tu mensaje. Inténtalo de nuevo.",
                )
                if (e.status == 401) estado.renovarChat()
            } finally {
                enviando = false
            }
        }
    }

    fun empezarGrabacion(): Boolean {
        if (ContextCompat.checkSelfPermission(contexto, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            microfono.launch(Manifest.permission.RECORD_AUDIO)
            return false
        }
        if (!grabadora.empezar()) {
            estado.avisar("No pudimos grabar. Inténtalo de nuevo.")
            return false
        }
        vibrar.performHapticFeedback(HapticFeedbackType.LongPress)
        return true
    }

    fun terminarGrabacion() {
        val (nota, corta) = grabadora.terminar()
        if (corta) estado.avisar("Mantén presionado el micrófono para grabar.")
        if (nota == null) return
        estado.enFondo {
            try {
                val bytes = withContext(Dispatchers.IO) { nota.readBytes() }
                chatActual.send(attachments = listOf(VatioUpload(bytes, nota.name, "audio/mp4")))
            } catch (_: VatioException) {
                estado.avisar("No pudimos mandar tu nota de voz. Inténtalo de nuevo.")
            } finally {
                nota.delete()
            }
        }
    }

    // Una nota de voz dura hasta 5 minutos: ahí se manda sola.
    LaunchedEffect(grabadora.grabando) {
        if (grabadora.grabando) {
            delay(MAX_GRABACION)
            terminarGrabacion()
        }
    }

    Column(
        Modifier
            .background(MaterialTheme.colorScheme.fondoChat)
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)),
    ) {
        if (adjuntos.isNotEmpty()) Pendientes(adjuntos) { adjuntos.removeAt(it) }
        Row(Modifier.padding(start = 4.dp, end = 8.dp, top = 6.dp, bottom = 8.dp), verticalAlignment = Alignment.Bottom) {
            if (grabadora.grabando) {
                Grabando(grabadora.inicio, grabadora.cancelar, Modifier.weight(1f).padding(start = 4.dp))
            } else {
                IconButton(onClick = { menu = true }, enabled = adjuntos.size < MAX_ADJUNTOS) {
                    Icon(painterResource(R.drawable.ic_add), contentDescription = "Adjuntar")
                }
                Campo(texto, { texto = it }, Modifier.weight(1f))
            }
            Spacer(Modifier.width(6.dp))
            if (listo && !grabadora.grabando) {
                FilledIconButton(onClick = ::enviar, enabled = !enviando, modifier = Modifier.size(48.dp)) {
                    Icon(painterResource(R.drawable.ic_send), contentDescription = "Enviar")
                }
            } else {
                Microfono(
                    grabando = grabadora.grabando,
                    alEmpezar = ::empezarGrabacion,
                    alMover = { grabadora.cancelar = it },
                    alSoltar = ::terminarGrabacion,
                    alTocar = { estado.avisar("Mantén presionado el micrófono para grabar una nota de voz.") },
                )
            }
        }
    }

    if (menu) {
        ModalBottomSheet(onDismissRequest = { menu = false }) {
            fun opcion(accion: () -> Unit) {
                menu = false
                accion()
            }
            Opcion(R.drawable.ic_photo_library, "Fotos") {
                opcion { fotos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
            }
            Opcion(R.drawable.ic_photo_camera, "Cámara") { opcion(::abrirCamara) }
            Opcion(R.drawable.ic_description, "Documento", "Tu CV en PDF, por ejemplo") {
                opcion { documentos.launch(arrayOf("application/pdf", "image/*", "text/plain")) }
            }
            Spacer(Modifier.height(16.dp))
        }
    }

    // Si la pantalla se va con una grabación andando, se descarta.
    DisposableEffect(Unit) {
        onDispose {
            grabadora.cancelar = true
            grabadora.terminar()
        }
    }
}

@Composable
private fun Opcion(icono: Int, titulo: String, detalle: String? = null, alTocar: () -> Unit) {
    ListItem(
        headlineContent = { Text(titulo) },
        supportingContent = detalle?.let { { Text(it) } },
        leadingContent = { Icon(painterResource(icono), null) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.clickable(onClick = alTocar),
    )
}

@Composable
private fun Campo(texto: String, alCambiar: (String) -> Unit, modifier: Modifier) {
    val colores = MaterialTheme.colorScheme
    val estilo = MaterialTheme.typography.bodyLarge
    BasicTextField(
        value = texto,
        onValueChange = alCambiar,
        modifier = modifier.semantics { contentDescription = "Mensaje" },
        textStyle = estilo.copy(color = colores.onSurface),
        cursorBrush = SolidColor(colores.primary),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        maxLines = 5,
        decorationBox = { campo ->
            Box(
                Modifier
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(24.dp))
                    .background(colores.burbujaChamba)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (texto.isEmpty()) Text("Mensaje", style = estilo, color = colores.onSurfaceVariant)
                campo()
            }
        },
    )
}

/** Mientras se graba: el tiempo y cómo cancelar. */
@Composable
private fun Grabando(inicio: Long, cancelar: Boolean, modifier: Modifier) {
    var ahora by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(Unit) {
        while (true) {
            ahora = SystemClock.elapsedRealtime()
            delay(250)
        }
    }
    val segundos = ((ahora - inicio) / 1000).coerceAtLeast(0)
    val colores = MaterialTheme.colorScheme
    Row(
        modifier
            .height(48.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(colores.burbujaChamba)
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (cancelar) {
            Icon(painterResource(R.drawable.ic_delete), null, Modifier.size(20.dp), tint = colores.error)
        } else {
            Box(Modifier.size(10.dp).background(colores.error, CircleShape))
        }
        Spacer(Modifier.width(10.dp))
        Text("%d:%02d".format(segundos / 60, segundos % 60), fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.weight(1f))
        Text(
            if (cancelar) "Suelta para cancelar" else "‹ Desliza para cancelar",
            color = if (cancelar) colores.error else colores.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

/**
 * El micrófono: un toque solo explica; mantenerlo presionado graba, soltarlo manda la nota y deslizar a la izquierda
 * la cancela. Crece mientras graba, como en WhatsApp.
 */
@Composable
private fun Microfono(
    grabando: Boolean,
    alEmpezar: () -> Boolean,
    alMover: (cancelar: Boolean) -> Unit,
    alSoltar: () -> Unit,
    alTocar: () -> Unit,
) {
    val empezar by rememberUpdatedState(alEmpezar)
    val mover by rememberUpdatedState(alMover)
    val soltar by rememberUpdatedState(alSoltar)
    val tocar by rememberUpdatedState(alTocar)
    val tamano by animateDpAsState(if (grabando) 60.dp else 48.dp, label = "microfono")
    val colores = MaterialTheme.colorScheme
    Box(
        Modifier
            .size(tamano)
            .clip(CircleShape)
            .background(if (grabando) colores.error else colores.primary)
            .semantics {
                role = Role.Button
                contentDescription = "Nota de voz: mantén presionado para grabar"
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    val abajo = awaitFirstDown()
                    var solto = false
                    withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                        waitForUpOrCancellation()
                        solto = true
                    }
                    if (solto) return@awaitEachGesture tocar()
                    if (!empezar()) return@awaitEachGesture
                    val limite = -90.dp.toPx()
                    while (true) {
                        val cambio = awaitPointerEvent().changes.firstOrNull { it.id == abajo.id } ?: break
                        if (!cambio.pressed) break
                        mover(cambio.position.x - abajo.position.x < limite)
                        cambio.consume()
                    }
                    soltar()
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(R.drawable.ic_mic), null, tint = if (grabando) colores.onError else colores.onPrimary)
    }
}

/** Los archivos listos para mandar, con una x para sacarlos. */
@Composable
private fun Pendientes(adjuntos: List<Pendiente>, alQuitar: (Int) -> Unit) {
    val colores = MaterialTheme.colorScheme
    LazyRow(
        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        itemsIndexed(adjuntos) { i, a ->
            Box {
                val forma = RoundedCornerShape(12.dp)
                if (a.miniatura != null) {
                    Image(a.miniatura, a.nombre, Modifier.size(70.dp).clip(forma), contentScale = ContentScale.Crop)
                } else {
                    Row(
                        Modifier.size(130.dp, 70.dp).clip(forma).background(colores.burbujaChamba).padding(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(painterResource(R.drawable.ic_description), null, tint = colores.onSurfaceVariant)
                        Spacer(Modifier.width(6.dp))
                        Text(a.nombre, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(6.dp, (-6).dp)
                        .size(24.dp)
                        .clip(CircleShape)
                        .background(colores.primary)
                        .clickable(onClickLabel = "quitar ${a.nombre}") { alQuitar(i) },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.ic_close), null, Modifier.size(16.dp), tint = colores.onPrimary)
                }
            }
        }
    }
}

/**
 * Lee lo que eligió la persona. Las fotos se achican a JPEG (Fotos.kt); lo demás va tal cual si pesa 8 MB o menos, y se
 * mira el tamaño antes de leerlo para no cargar un archivo enorme en memoria.
 */
private fun leer(contexto: Context, uri: Uri): Pendiente {
    val r = contexto.contentResolver
    var nombre = "archivo"
    var tamano = -1L
    r.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
            nombre = c.getString(0) ?: nombre
            if (!c.isNull(1)) tamano = c.getLong(1)
        }
    }
    if (r.getType(uri).orEmpty().startsWith("image/")) {
        comprimir(contexto, uri)?.let { (bytes, miniatura) ->
            return Pendiente(VatioUpload(bytes, nombre.substringBeforeLast('.') + ".jpg", "image/jpeg"), nombre, miniatura)
        }
    }
    if (tamano > VatioUpload.MAX_BYTES) throw ArchivoError("$nombre pesa más de 8 MB.")
    val upload = VatioUpload.fromUri(contexto, uri)
    if (upload.bytes.size > VatioUpload.MAX_BYTES) throw ArchivoError("$nombre pesa más de 8 MB.")
    return Pendiente(upload, nombre, null)
}

/** La nota de voz: AAC en .m4a, que Vatio transcribe y le pasa a Chamba. */
private class Grabadora(private val contexto: Context) {
    var grabando by mutableStateOf(false)
        private set
    var cancelar by mutableStateOf(false)
    var inicio = 0L
        private set
    private var grabadora: MediaRecorder? = null
    private var archivo: File? = null

    fun empezar(): Boolean {
        val f = File(contexto.cacheDir, "archivos/nota-${System.currentTimeMillis()}.m4a").apply { parentFile?.mkdirs() }
        val g = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(contexto) else @Suppress("DEPRECATION") MediaRecorder()
        return try {
            g.setAudioSource(MediaRecorder.AudioSource.MIC)
            g.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            g.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            g.setAudioEncodingBitRate(64_000)
            g.setAudioSamplingRate(44_100)
            g.setAudioChannels(1)
            g.setOutputFile(f.absolutePath)
            g.prepare()
            g.start()
            grabadora = g
            archivo = f
            inicio = SystemClock.elapsedRealtime()
            cancelar = false
            grabando = true
            true
        } catch (_: Exception) {
            g.release()
            f.delete()
            false
        }
    }

    /**
     * Termina la grabación. Devuelve el archivo si hay una nota que mandar (null si se canceló) y si fue tan corta que
     * parece un toque.
     */
    fun terminar(): Pair<File?, Boolean> {
        val g = grabadora ?: return null to false
        val f = archivo
        grabadora = null
        archivo = null
        grabando = false
        val corta = SystemClock.elapsedRealtime() - inicio < 800
        // stop() falla si no alcanzó a grabar nada.
        val ok = runCatching { g.stop() }.isSuccess
        g.release()
        if (!ok || cancelar || corta) {
            f?.delete()
            return null to (corta && !cancelar)
        }
        return f to false
    }
}
