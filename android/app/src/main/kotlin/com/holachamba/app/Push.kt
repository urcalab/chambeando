package com.holachamba.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Las notificaciones de avisos nuevos, por Firebase Cloud Messaging. Firebase se inicia a mano con los datos de
 * android/firebase.properties (BuildConfig), sin el plugin de google-services; sin ellos la app funciona igual, sin
 * notificaciones.
 */
object Push {
    /** El canal que nombra el backend (src/push.ts, `channel_id`). */
    const val CANAL = "avisos"
    private var listo = false

    fun iniciar(context: Context) {
        val canal = NotificationChannel(CANAL, "Avisos nuevos", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Cuando Chamba encuentra avisos de trabajo para ti"
        }
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(canal)
        if (BuildConfig.FIREBASE_APPLICATIONID.isEmpty()) return
        listo = runCatching {
            val opciones = FirebaseOptions.Builder()
                .setApplicationId(BuildConfig.FIREBASE_APPLICATIONID)
                .setApiKey(BuildConfig.FIREBASE_APIKEY)
                .setProjectId(BuildConfig.FIREBASE_PROJECTID)
                .setGcmSenderId(BuildConfig.FIREBASE_GCMSENDERID)
                .build()
            FirebaseApp.initializeApp(context, opciones)
        }.isSuccess
    }

    fun activas(context: Context) = NotificationManagerCompat.from(context).areNotificationsEnabled()

    /** El token de FCM de este teléfono; null sin Firebase o sin Google Play. */
    suspend fun token(): String? {
        if (!listo) return null
        return suspendCancellableCoroutine { c ->
            FirebaseMessaging.getInstance().token.addOnCompleteListener { t ->
                c.resume(if (t.isSuccessful) t.result else null)
            }
        }
    }

    /** Al tocarla se abre la app en la pantalla que dice el backend (`pantalla`: "chat", o "avisos", el historial). */
    fun alTocar(context: Context, pantalla: String?): PendingIntent = PendingIntent.getActivity(
        context,
        0,
        Intent(context, MainActivity::class.java).putExtra("pantalla", pantalla ?: "avisos"),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
}

/** El token nuevo va al backend; con la app abierta, la notificación la muestra la app (FCM solo lo hace en segundo plano). */
class Mensajeria : FirebaseMessagingService() {
    override fun onNewToken(token: String) = estado.registrarPush(token)

    override fun onMessageReceived(mensaje: RemoteMessage) {
        estado.refrescarEnFondo()
        val n = mensaje.notification ?: return
        // Lo que Chamba escribió no se avisa si la persona está mirando el chat: lo ve llegar ahí, como en WhatsApp.
        if (mensaje.data["pantalla"] == "chat" && estado.enChat) return
        val permitido = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (!permitido) return
        val notificacion = NotificationCompat.Builder(this, Push.CANAL)
            .setSmallIcon(R.drawable.ic_notificacion)
            .setColor(getColor(R.color.tinta))
            .setContentTitle(n.title)
            .setContentText(n.body)
            .setAutoCancel(true)
            .setContentIntent(Push.alTocar(this, mensaje.data["pantalla"]))
            .build()
        NotificationManagerCompat.from(this).notify(1, notificacion)
    }
}
