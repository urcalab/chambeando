package com.holachamba.app

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

fun tokenDeAviso(url: String): String? {
    if (!esAviso(url)) return null
    return Uri.parse(url).path.orEmpty().removePrefix("/r/").takeIf { it.isNotEmpty() && '/' !in it }
}

class AvisoEnChat(val titulo: String, val datos: List<String>, val link: String, val token: String) {
    companion object {
        private val linkDeAviso = Regex("""https?://holachamba\.com/r/[A-Za-z0-9]+""")

        fun desde(parte: String): AvisoEnChat? {
            val links = linkDeAviso.findAll(parte).toList()
            if (links.size != 1) return null
            val link = links.first().value
            val token = tokenDeAviso(link) ?: return null
            val lineas = parte.lines().map { it.trim() }.filter { it.isNotEmpty() && link !in it }
            val titulo = lineas.firstOrNull() ?: return null
            return AvisoEnChat(titulo, lineas.drop(1), link, token)
        }
    }
}

@Composable
fun TarjetaAviso(aviso: AvisoEnChat, alAbrir: () -> Unit, alPostular: () -> Unit) {
    val c = MaterialTheme.colorScheme
    val t = MaterialTheme.typography
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
        Column(
            Modifier
                .fillMaxWidth(0.82f)
                .clip(RoundedCornerShape(16.dp))
                .background(c.burbujaChamba)
                .clickable(onClickLabel = "abrir el aviso completo", onClick = alAbrir)
                .padding(start = 14.dp, end = 6.dp, top = 12.dp, bottom = 6.dp),
        ) {
            Text(
                remember(aviso.titulo) { textoChamba(aviso.titulo, c.link) },
                Modifier.padding(end = 8.dp),
                style = t.titleMedium,
                fontWeight = FontWeight.Bold,
            )
            for (dato in aviso.datos) {
                Text(
                    remember(dato) { textoChamba(dato, c.link) },
                    Modifier.padding(top = 3.dp, end = 8.dp),
                    style = t.bodyMedium,
                    color = if (dato.startsWith("Sueldo")) c.onSurface else c.onSurfaceVariant,
                )
            }
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Button(
                    onClick = alPostular,
                    colors = ButtonDefaults.buttonColors(containerColor = Marca.amarillo, contentColor = Marca.tinta),
                ) { Text("Postular") }
                Spacer(Modifier.weight(1f))
                TextButton(onClick = alAbrir, colors = ButtonDefaults.textButtonColors(contentColor = c.link)) {
                    Text("Ver aviso")
                    Icon(painterResource(R.drawable.ic_chevron_right), null, Modifier.size(18.dp))
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DetalleDeLink(estado: Estado, token: String, alCerrar: () -> Unit) {
    val abrir = LocalUriHandler.current
    var aviso by remember(token) { mutableStateOf<Aviso?>(null) }
    var error by remember(token) { mutableStateOf<String?>(null) }
    LaunchedEffect(token) {
        try {
            aviso = Aviso(estado.api.get("/app/avisos/$token"))
            if ((estado.yo?.avisosNuevos ?: 0) > 0) estado.refrescar()
        } catch (e: ApiError) {
            error = e.message
        }
    }
    ModalBottomSheet(onDismissRequest = alCerrar) {
        val a = aviso
        val e = error
        if (a != null) {
            ContenidoDetalle(a)
        } else {
            Column(
                Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, bottom = 32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (e == null) {
                    CircularProgressIndicator(Modifier.padding(24.dp))
                } else {
                    Text(e, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
                    TextButton(onClick = { abrir.openUri("https://holachamba.com/r/$token") }, Modifier.padding(top = 8.dp)) {
                        Text("Abrir en el portal")
                    }
                }
            }
        }
    }
}
