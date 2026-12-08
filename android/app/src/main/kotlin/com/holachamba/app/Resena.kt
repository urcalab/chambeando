package com.holachamba.app

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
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

private tailrec fun Context.actividad(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.actividad()
    else -> null
}
