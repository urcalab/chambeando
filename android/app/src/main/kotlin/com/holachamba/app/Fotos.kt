package com.holachamba.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.media.ThumbnailUtils
import android.net.Uri
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.ByteArrayOutputStream

// Sin librería de imágenes: BitmapFactory, achicando al decodificar para no cargar fotos enteras en memoria.

/** El divisor (potencia de 2) que deja el lado mayor en [lado] px o un poco más. */
private fun muestra(opciones: BitmapFactory.Options, lado: Int): Int {
    var m = 1
    while (maxOf(opciones.outWidth, opciones.outHeight) / (m * 2) >= lado) m *= 2
    return m
}

/** Las fotos del chat ya bajadas, por id del adjunto; hasta 24 MB. */
val fotosDelChat = object : LruCache<Long, ImageBitmap>(24 * 1024 * 1024) {
    override fun sizeOf(key: Long, value: ImageBitmap) = value.width * value.height * 4
}

/** Una foto del chat, achicada a lo que se ve en la burbuja. */
fun decodificar(bytes: ByteArray, lado: Int): ImageBitmap? {
    val bordes = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bordes)
    if (bordes.outWidth <= 0) return null
    val opciones = BitmapFactory.Options().apply { inSampleSize = muestra(bordes, lado) }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opciones)?.asImageBitmap()
}

/**
 * Una foto elegida o sacada con la cámara, lista para mandar: JPEG de 2000 px como máximo y derecha según su EXIF. Una
 * foto del teléfono pesa varios MB y Chamba no necesita más. Devuelve también la miniatura para el redactor; null si
 * Android no sabe leer la imagen (entonces va el archivo tal cual).
 */
fun comprimir(contexto: Context, uri: Uri): Pair<ByteArray, ImageBitmap>? {
    val r = contexto.contentResolver
    val bordes = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    r.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bordes) }
    if (bordes.outWidth <= 0) return null
    val opciones = BitmapFactory.Options().apply { inSampleSize = muestra(bordes, 2000) }
    val foto = r.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opciones) } ?: return null
    val giro = runCatching {
        r.openInputStream(uri)?.use {
            when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
        }
    }.getOrNull() ?: 0f
    val escala = minOf(1f, 2000f / maxOf(foto.width, foto.height))
    val matriz = Matrix().apply {
        postScale(escala, escala)
        postRotate(giro)
    }
    val lista = Bitmap.createBitmap(foto, 0, 0, foto.width, foto.height, matriz, true)
    val bytes = ByteArrayOutputStream().use {
        lista.compress(Bitmap.CompressFormat.JPEG, 85, it)
        it.toByteArray()
    }
    return bytes to ThumbnailUtils.extractThumbnail(lista, 210, 210).asImageBitmap()
}
