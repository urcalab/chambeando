package com.holachamba.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException

/** Un error que se le muestra a la persona tal cual: el backend escribe sus mensajes para ella. */
class ApiError(val status: Int, override val message: String) : Exception(message)

/**
 * El backend (src/app.ts del repositorio). La URL sale de BuildConfig: en debug el Mac visto desde el emulador, en
 * release producción. OkHttp ya viene con el SDK de Vatio. [sesion] es el token de la sesión de este teléfono.
 */
class Api(private val http: OkHttpClient, private val sesion: () -> String?) {
    suspend fun get(ruta: String): JSONObject = enviar(ruta, null)

    suspend fun post(ruta: String, cuerpo: JSONObject = JSONObject(), conSesion: Boolean = true): JSONObject =
        enviar(ruta, cuerpo, conSesion)

    /** Los bytes de una URL firmada (las fotos del chat), sin la sesión; null si no se pudo. */
    suspend fun bajar(url: String): ByteArray? = withContext(Dispatchers.IO) {
        try {
            http.newCall(Request.Builder().url(url).build()).execute().use { if (it.isSuccessful) it.body?.bytes() else null }
        } catch (_: IOException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    private suspend fun enviar(ruta: String, cuerpo: JSONObject?, conSesion: Boolean = true): JSONObject =
        withContext(Dispatchers.IO) {
            val pedido = Request.Builder().url(BuildConfig.API_URL + ruta)
            val token = sesion()
            if (conSesion && token != null) pedido.header("Authorization", "Bearer $token")
            if (cuerpo != null) pedido.post(cuerpo.toString().toRequestBody(JSON))
            val (status, texto) = try {
                http.newCall(pedido.build()).execute().use { it.code to it.body?.string().orEmpty() }
            } catch (_: IOException) {
                throw ApiError(0, "No pudimos conectarnos. Revisa tu internet e inténtalo de nuevo.")
            }
            val json = try {
                JSONObject(texto)
            } catch (_: JSONException) {
                JSONObject()
            }
            if (status >= 400) {
                throw ApiError(status, json.optString("error").ifBlank { "Algo falló. Inténtalo de nuevo en un rato." })
            }
            json
        }

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}
