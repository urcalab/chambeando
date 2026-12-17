package com.holachamba.app

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import com.google.android.play.core.review.ReviewManagerFactory
import kotlinx.coroutines.delay

/**
 * Pide la reseña de Google Play cuando un aviso le sirvió, como mucho una vez cada 120 días: Play decide si la muestra
 * (tiene su propio límite) y la app no sabe qué contestó. Espera un poco para no taparle lo que acaba de tocar.
 */
suspend fun pedirResenaSiToca(contexto: Context) {
    val actividad = contexto.actividad() ?: return
    val prefs = actividad.getSharedPreferences("resena", Context.MODE_PRIVATE)
    val ahora = System.currentTimeMillis()
    if (ahora - prefs.getLong("pedida_en", 0) < 120L * 24 * 3600 * 1000) return
    prefs.edit().putLong("pedida_en", ahora).apply()
    delay(1500)
    val gestor = ReviewManagerFactory.create(actividad)
    gestor.requestReviewFlow().addOnCompleteListener { pedido ->
        if (pedido.isSuccessful && !actividad.isFinishing) gestor.launchReviewFlow(actividad, pedido.result)
    }
}

fun esAviso(url: String): Boolean {
    val uri = Uri.parse(url)
    return uri.host == "holachamba.com" && uri.path.orEmpty().startsWith("/r/")
}

fun volvioDePostular(contexto: Context): Boolean {
    val prefs = contexto.getSharedPreferences("resena", Context.MODE_PRIVATE)
    val desde = prefs.getLong("postulo_en", 0)
    if (desde == 0L) return false
    prefs.edit().remove("postulo_en").apply()
    return System.currentTimeMillis() - desde in 30_000L..2 * 3600_000L
}

@Composable
fun AnotaPostulaciones(contenido: @Composable () -> Unit) {
    val contexto = LocalContext.current
    val sistema = LocalUriHandler.current
    val anota = remember(sistema) {
        object : UriHandler {
            override fun openUri(uri: String) {
                if (esAviso(uri)) {
                    contexto.getSharedPreferences("resena", Context.MODE_PRIVATE).edit()
                        .putLong("postulo_en", System.currentTimeMillis()).apply()
                }
                sistema.openUri(uri)
            }
        }
    }
    CompositionLocalProvider(LocalUriHandler provides anota, content = contenido)
}

private tailrec fun Context.actividad(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.actividad()
    else -> null
}
