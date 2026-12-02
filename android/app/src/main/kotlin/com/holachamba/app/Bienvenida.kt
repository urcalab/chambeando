package com.holachamba.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * Sin sesión. Quien es nuevo toca Empezar y habla con Chamba de inmediato, sin escribir nada. Quien ya le habla por
 * WhatsApp toca el link que Chamba le mandó: abre la app, o la tienda, que lo trae de vuelta (Install Referrer), y entra
 * con su búsqueda. "Tengo un link" es para pegarlo si no.
 */
@Composable
fun Bienvenida(estado: Estado) {
    val scope = rememberCoroutineScope()
    var conLink by rememberSaveable { mutableStateOf(false) }
    var link by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var ocupado by remember { mutableStateOf(false) }
    val campo = remember { FocusRequester() }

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

    fun canjear() {
        val token = tokenDe(link)
        if (token == null) {
            error = "Ese no es el link de Chamba. Cópialo completo desde WhatsApp."
            return
        }
        scope.launch {
            ocupado = true
            error = null
            try {
                estado.canjear(token)
            } catch (e: ApiError) {
                error = e.message
            } finally {
                ocupado = false
            }
        }
    }

    Scaffold(snackbarHost = { SnackbarHost(LocalAvisos.current) }) { relleno ->
        BoxWithConstraints(Modifier.padding(relleno).imePadding()) {
            Column(
                Modifier
                    .verticalScroll(rememberScrollState())
                    .heightIn(min = maxHeight)
                    .padding(horizontal = 24.dp, vertical = 32.dp),
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Column {
                    Spacer(Modifier.height(16.dp))
                    Logo()
                    Spacer(Modifier.height(28.dp))
                    Text(
                        "Chamba busca trabajo por ti",
                        style = MaterialTheme.typography.displaySmall,
                        fontWeight = FontWeight.Bold,
                    )
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "Le cuentas qué buscas y te avisa cuando aparece un aviso que te sirve, de los portales de " +
                            "empleo más grandes de tu país. Es gratis.",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(32.dp))
                    Button(
                        onClick = ::empezar,
                        enabled = !empezando && !ocupado && !estado.entrando,
                        modifier = Modifier.fillMaxWidth().height(52.dp),
                    ) {
                        if (empezando) {
                            CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                        } else {
                            Text("Empezar", style = MaterialTheme.typography.titleMedium)
                        }
                    }
                    errorInicio?.let {
                        Spacer(Modifier.height(8.dp))
                        Text(it, Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center)
                    }
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "¿Ya hablas con Chamba por WhatsApp? Toca el link que te mandó y entras con tu búsqueda.",
                        Modifier.fillMaxWidth(),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(Modifier.height(20.dp))
                    if (!conLink) {
                        TextButton(onClick = { conLink = true }, Modifier.fillMaxWidth()) { Text("Tengo un link") }
                    } else {
                        // Con el teclado abierto, el campo, el error y el botón quedan a la vista.
                        val traer = remember { BringIntoViewRequester() }
                        val teclado = WindowInsets.ime.getBottom(LocalDensity.current) > 0
                        LaunchedEffect(teclado, error) { traer.bringIntoView() }
                        Column(Modifier.bringIntoViewRequester(traer)) {
                            OutlinedTextField(
                                value = link,
                                onValueChange = {
                                    link = it
                                    error = null
                                },
                                modifier = Modifier.fillMaxWidth().focusRequester(campo),
                                label = { Text("El link que te mandó Chamba") },
                                placeholder = { Text("holachamba.com/a/…") },
                                singleLine = true,
                                isError = error != null,
                                supportingText = error?.let { { Text(it) } },
                                keyboardOptions = KeyboardOptions(
                                    autoCorrectEnabled = false,
                                    keyboardType = KeyboardType.Uri,
                                    imeAction = ImeAction.Go,
                                ),
                                keyboardActions = KeyboardActions(onGo = { canjear() }),
                            )
                            Spacer(Modifier.height(8.dp))
                            FilledTonalButton(
                                onClick = ::canjear,
                                enabled = !ocupado && link.isNotBlank(),
                                modifier = Modifier.fillMaxWidth().height(48.dp),
                            ) {
                                if (ocupado) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp) else Text("Entrar")
                            }
                        }
                        LaunchedEffect(Unit) { campo.requestFocus() }
                    }
                }
                Terminos(Modifier.padding(top = 32.dp))
            }
        }
    }
}

@Composable
private fun Terminos(modifier: Modifier = Modifier) {
    val link = TextLinkStyles(SpanStyle(textDecoration = TextDecoration.Underline))
    Text(
        buildAnnotatedString {
            append("Al empezar aceptas los ")
            withLink(LinkAnnotation.Url("https://holachamba.com/terminos", link)) {
                append("términos y la política de privacidad")
            }
            append(". Guardamos lo que le cuentas a Chamba sobre el trabajo que buscas, y tu número si entras con tu link de WhatsApp.")
        },
        modifier,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
