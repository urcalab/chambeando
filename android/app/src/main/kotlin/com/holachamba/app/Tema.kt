package com.holachamba.app

import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Los colores de holachamba.com (site/index.html). La marca entra por color: el amarillo y la tinta. */
object Marca {
    val papel = Color(0xFFF2F5F1)
    val tinta = Color(0xFF12241F)
    val apagado = Color(0xFF54655F)
    val linea = Color(0xFFD5DDD7)
    val amarillo = Color(0xFFFFD94A)
    val peligro = Color(0xFFB3261E)
}

private val claro = lightColorScheme(
    primary = Marca.tinta,
    onPrimary = Color.White,
    primaryContainer = Marca.amarillo,
    onPrimaryContainer = Marca.tinta,
    secondary = Marca.apagado,
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFD6F3C4),
    onSecondaryContainer = Marca.tinta,
    background = Marca.papel,
    onBackground = Marca.tinta,
    surface = Marca.papel,
    onSurface = Marca.tinta,
    surfaceVariant = Color(0xFFE6EBE3),
    onSurfaceVariant = Marca.apagado,
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFF8FAF7),
    surfaceContainer = Color(0xFFEDF1EB),
    surfaceContainerHigh = Color(0xFFE6EBE3),
    surfaceContainerHighest = Color(0xFFDFE5DC),
    outline = Color(0xFF8A9A93),
    outlineVariant = Marca.linea,
    error = Marca.peligro,
)

// De noche el amarillo pasa a ser el color principal: la tinta no se ve sobre el fondo oscuro.
private val oscuro = darkColorScheme(
    primary = Marca.amarillo,
    onPrimary = Marca.tinta,
    primaryContainer = Marca.amarillo,
    onPrimaryContainer = Marca.tinta,
    secondary = Color(0xFFA9B7B0),
    onSecondary = Marca.tinta,
    secondaryContainer = Color(0xFF1F3B2A),
    onSecondaryContainer = Color(0xFFE3EAE5),
    background = Color(0xFF101714),
    onBackground = Color(0xFFE3EAE5),
    surface = Color(0xFF101714),
    onSurface = Color(0xFFE3EAE5),
    surfaceVariant = Color(0xFF1A2420),
    onSurfaceVariant = Color(0xFFA9B7B0),
    surfaceContainerLowest = Color(0xFF0B110E),
    surfaceContainerLow = Color(0xFF161E1A),
    surfaceContainer = Color(0xFF1A2320),
    surfaceContainerHigh = Color(0xFF232D29),
    surfaceContainerHighest = Color(0xFF2D3833),
    outline = Color(0xFF7D8C85),
    outlineVariant = Color(0xFF34413B),
)

private val ColorScheme.esOscuro get() = background.luminance() < 0.5f

/** El fondo del chat y las burbujas, como en WhatsApp: las propias en verde claro, las de Chamba blancas. */
val ColorScheme.fondoChat get() = if (esOscuro) Color(0xFF0B110E) else Color(0xFFE6EBE3)
val ColorScheme.burbujaPropia get() = if (esOscuro) Color(0xFF1F3B2A) else Color(0xFFD6F3C4)
val ColorScheme.burbujaChamba get() = if (esOscuro) Color(0xFF1E2824) else Color.White
val ColorScheme.link get() = if (esOscuro) Color(0xFF8AB4F8) else Color(0xFF1B5E9E)

/** Las tarjetas y grupos de opciones: blancas sobre el papel, como en la página. */
val ColorScheme.tarjeta get() = surfaceContainerLowest

@Composable
fun ChambaTema(contenido: @Composable () -> Unit) =
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) oscuro else claro, content = contenido)

/** El logo de la página: HolaChamba.com en el amarillo, con el .com más liviano. */
@Composable
fun Logo(modifier: Modifier = Modifier) {
    Surface(modifier, color = Marca.amarillo, contentColor = Marca.tinta, shape = RoundedCornerShape(6.dp)) {
        Text(
            buildAnnotatedString {
                append("HolaChamba")
                withStyle(SpanStyle(fontWeight = FontWeight.Medium)) { append(".com") }
            },
            Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
            fontSize = 28.sp,
            fontWeight = FontWeight.ExtraBold,
            letterSpacing = (-0.5).sp,
        )
    }
}

/** El círculo amarillo con la C de Chamba. La letra sigue al círculo, no al tamaño de letra del teléfono. */
@Composable
fun AvatarChamba(tamano: Dp, modifier: Modifier = Modifier) {
    Box(
        modifier.size(tamano).background(Marca.amarillo, CircleShape).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        val letra = with(LocalDensity.current) { (tamano * 0.5f).toSp() }
        Text("C", color = Marca.tinta, fontSize = letra, fontWeight = FontWeight.ExtraBold)
    }
}

/** La flecha para volver de las pantallas que se abren encima del chat. */
@Composable
fun Volver(alVolver: () -> Unit) {
    IconButton(onClick = alVolver) {
        Icon(painterResource(R.drawable.ic_arrow_back), contentDescription = "Volver")
    }
}
