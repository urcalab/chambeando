package com.holachamba.app

import ai.vatio.VatioMessage
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.time.Duration
import java.time.Instant
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch

/**
 * El ritmo de una conversación por WhatsApp con un amigo. Chamba no se pone a escribir apenas le llega un mensaje:
 * primero lo lee. Y una respuesta de varios párrafos le llega a la persona de a una burbuja, con "escribiendo…" entre
 * una y otra, el rato que toma escribir cada una.
 *
 * Vatio entrega la respuesta entera de una vez (y por WhatsApp sale como un solo mensaje, que es lo que se paga): el
 * ritmo lo pone la app. Lo que ya estaba en la conversación se ve de una vez.
 */
class Ritmo {
    /** Cuántas burbujas se ven de las respuestas que están llegando. Las que no están aquí se ven enteras. */
    private val visibles = mutableStateMapOf<Long, Int>()

    /** Chamba escribe la burbuja que sigue. */
    var escribiendo by mutableStateOf(false)
        private set

    /** Chamba lee el mensaje que le llegó: todavía no escribe, aunque Vatio ya esté preparando la respuesta. */
    var leyendo by mutableStateOf(false)
        private set

    /** Cuántas burbujas aparecieron: cambia con cada una, para bajar hasta ella. */
    var aparecidas by mutableIntStateOf(0)
        private set

    /** [escrita]: mientras Vatio la preparaba se vio "escribiendo…", así que la primera burbuja aparece apenas llega. */
    private class Respuesta(val id: Long, val partes: List<String>, val escrita: Boolean)

    private val vistos = HashSet<Long>()
    private val cola = ArrayDeque<Respuesta>()
    private var tarea: Job? = null
    private var lectura: Job? = null

    /** Cuántas burbujas mostrar de un mensaje; null, todas. */
    fun visibles(m: VatioMessage): Int? =
        visibles[m.id] ?: if (!m.isFromVisitor && m.id !in vistos && enVivo(m)) 0 else null // espera su turno

    /** Sigue los mensajes de la conversación mientras está abierta. */
    suspend fun seguir(mensajes: Flow<List<VatioMessage>>) = coroutineScope {
        mensajes.collect { observar(it, this) }
    }

    private fun observar(mensajes: List<VatioMessage>, scope: CoroutineScope) {
        var llegaron = false
        for (m in mensajes) {
            if (!vistos.add(m.id)) continue
            if (m.isFromVisitor) {
                // Lo que acaba de mandar (al confirmarse cambia de id y ya no está pendiente).
                if (m.isPending) leer(scope)
            } else if (enVivo(m)) {
                cola.addLast(Respuesta(m.id, partes(m), escrita = !leyendo))
                visibles[m.id] = 0
                llegaron = true
            }
        }
        if (llegaron) avanzar(scope)
    }

    /**
     * Llegó un mensaje de la persona. Lo que faltaba de la respuesta anterior aparece de una vez (si no, quedaría encima
     * de lo que acaba de escribir) y Chamba lo lee antes de ponerse a escribir.
     */
    private fun leer(scope: CoroutineScope) {
        tarea?.cancel()
        tarea = null
        cola.clear()
        visibles.clear()
        escribiendo = false
        lectura?.cancel()
        leyendo = true
        lectura = scope.launch {
            delay(Random.nextLong(900, 1500))
            leyendo = false
            avanzar(scope)
        }
    }

    private fun avanzar(scope: CoroutineScope) {
        if (tarea != null || leyendo || cola.isEmpty()) return
        tarea = scope.launch { mostrar() }
    }

    /** Muestra las respuestas en cola, burbuja por burbuja. */
    private suspend fun mostrar() {
        var anterior = false
        while (true) {
            val r = cola.firstOrNull() ?: break
            r.partes.forEachIndexed { i, parte ->
                if (i > 0 || anterior || !r.escrita) {
                    escribiendo = true
                    delay(tecleo(parte))
                    escribiendo = false
                }
                visibles[r.id] = i + 1
                aparecidas++
                anterior = true
                // Un respiro entre que llega una burbuja y empieza a escribir la siguiente.
                if (i < r.partes.lastIndex) delay(400)
            }
            cola.removeFirst()
            visibles.remove(r.id)
        }
        tarea = null
    }

    companion object {
        /**
         * Los párrafos de un mensaje, una burbuja cada uno. Los de la persona van enteros. Con adjuntos, el contenido
         * puede ser solo un rótulo ("Image", "Audio"): queda vacío y se dibuja el adjunto. Los links que Chamba manda
         * como botones van aparte, al pie.
         */
        fun partes(m: VatioMessage): List<String> {
            val texto = when {
                m.isMediaLabel -> ""
                !m.isFromVisitor && m.buttons.any { it.type == "url" } -> m.textWithoutButtons
                else -> m.content
            }
            if (m.isFromVisitor) return listOf(texto)
            return texto.split(lineaEnBlanco).map { it.trim() }.filter { it.isNotEmpty() }.ifEmpty { listOf(texto) }
        }

        private val lineaEnBlanco = Regex("""\n\s*\n""")

        /** Lo que tarda en escribir una burbuja: más si es larga, sin pasar de un par de segundos. */
        private fun tecleo(parte: String): Long =
            ((parte.length * 25L).coerceIn(800L, 2200L) * Random.nextDouble(0.85, 1.15)).toLong()

        /** Un mensaje de los últimos dos minutos, que se está viendo llegar. Lo anterior se muestra de una vez. */
        private fun enVivo(m: VatioMessage): Boolean =
            Duration.between(m.createdAt, Instant.now()).abs() < Duration.ofMinutes(2)
    }
}
