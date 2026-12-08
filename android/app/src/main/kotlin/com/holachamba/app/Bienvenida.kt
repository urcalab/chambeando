package com.holachamba.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * Sin sesión. Quien es nuevo toca Empezar y habla con Chamba de inmediato, sin escribir nada. Quien ya le habla por
 * WhatsApp no pasa por aquí: toca el link que Chamba le mandó, que abre la app (o la tienda, que lo trae de vuelta con el
 * Install Referrer) y entra con su búsqueda.
 */
@Composable
fun Bienvenida(estado: Estado) {
    val scope = rememberCoroutineScope()
    var empezando by remember { mutableStateOf(false) }
    var errorInicio by remember { mutableStateOf<String?>(null) }

    fun empezar() {
        scope.launch {
            empezando = true
            errorInicio = null
            try {
                estado.empezar()
            } catch (e: ApiError) {
                errorInicio = e.message
            } finally {
                empezando = false
            }
        }
    }

    Scaffold(snackbarHost = { SnackbarHost(LocalAvisos.current) }) { relleno ->
        BoxWithConstraints(Modifier.padding(relleno)) {
            Column(
                Modifier
                    .verticalScroll(rememberScrollState())
                    .heightIn(min = maxHeight)
                    .padding(horizontal = 24.dp, vertical = 32.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Column {
                    Spacer(Modifier.height(16.dp))
                    AvatarChamba(72.dp)
                    Spacer(Modifier.height(28.dp))
                    Text(
                        "El agente Chamba busca trabajo por ti",
                        style = MaterialTheme.typography.displaySmall,
                        fontWeight = FontWeight.Bold,
                    )
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "Le cuentas qué buscas y te avisa cuando aparece un aviso que te sirve, de los portales de " +
                            "empleo más grandes de Chile. Es gratis.",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Column(Modifier.padding(top = 32.dp)) {
                    Button(
                        onClick = ::empezar,
                        enabled = !empezando && !estado.entrando,
                        modifier = Modifier.fillMaxWidth().height(52.dp),
                    ) {
                        if (empezando || estado.entrando) {
                            CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                        } else {
                            Text("Aceptar y empezar", style = MaterialTheme.typography.titleMedium)
                        }
                    }
                    errorInicio?.let {
                        Spacer(Modifier.height(8.dp))
                        Text(it, Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center)
                    }
                    Terminos(Modifier.padding(top = 16.dp))
                }
            }
        }
    }
}

@Composable
private fun Terminos(modifier: Modifier = Modifier) {
    val link = TextLinkStyles(SpanStyle(textDecoration = TextDecoration.Underline))
    Text(
        buildAnnotatedString {
            append(
                "Chamba es un agente de IA: lo que le escribes o le mandas (tu CV, fotos, notas de voz) lo procesan " +
                    "servicios de IA de terceros para responderte y elegir avisos. Al empezar aceptas eso y los ",
            )
            withLink(LinkAnnotation.Url("https://holachamba.com/terminos", link)) {
                append("términos y la política de privacidad")
            }
            append(".")
        },
        modifier.fillMaxWidth(),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
}
