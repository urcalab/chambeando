package com.holachamba.app

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle

private val partes = Regex("""(https?://[^\s)]+)|(\*\*?)([^*\n]+)\2""")

/**
 * Texto como lo escribe Chamba: *negrita* al estilo WhatsApp (o **negrita** de Markdown, que a veces usa) y links que se
 * abren al tocarlos. El punto o la coma pegados al final de un link no son parte de él.
 */
fun textoChamba(texto: String, colorLink: Color): AnnotatedString = buildAnnotatedString {
    val estiloLink = TextLinkStyles(SpanStyle(color = colorLink, textDecoration = TextDecoration.Underline))
    var desde = 0
    for (m in partes.findAll(texto)) {
        append(texto, desde, m.range.first)
        val link = m.groups[1]?.value
        if (link != null) {
            val limpio = link.trimEnd('.', ',', ';', ':')
            withLink(LinkAnnotation.Url(limpio, estiloLink)) { append(limpio) }
            append(link.substring(limpio.length))
        } else {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(m.groupValues[3]) }
        }
        desde = m.range.last + 1
    }
    append(texto, desde, texto.length)
}
