package com.holachamba.app

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent { ChambaTema { Raiz(estado) } }
        // Si Android recrea la actividad trae el mismo intent, que ya se usó.
        if (savedInstanceState == null) procesar(intent)
    }

    override fun onResume() {
        super.onResume()
        estado.enPantalla = true
    }

    override fun onPause() {
        estado.enPantalla = false
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        procesar(intent)
    }

    /** El link para entrar (holachamba.com/a/<token>) o una notificación: lo que Chamba escribió abre el chat. */
    private fun procesar(intent: Intent) {
        val token = intent.data?.takeIf { intent.action == Intent.ACTION_VIEW }?.let { tokenDe(it.toString()) }
        when {
            token != null -> estado.entrar(token)
            intent.getStringExtra("pantalla") == "avisos" -> estado.abrirHistorial()
            intent.getStringExtra("pantalla") == "chat" -> estado.alChat()
        }
    }
}

/** Para avisar algo abajo de la pantalla desde cualquier parte. */
val LocalAvisos = staticCompositionLocalOf { SnackbarHostState() }

@Composable
private fun Raiz(estado: Estado) {
    val avisos = remember { SnackbarHostState() }
    LaunchedEffect(Unit) {
        for (mensaje in estado.mensajes) avisos.showSnackbar(mensaje)
    }
    CompositionLocalProvider(LocalAvisos provides avisos) {
        when {
            estado.entrando || estado.cargando -> Cargando()
            estado.sesion == null -> Bienvenida(estado)
            else -> ConSesion(estado)
        }
    }
}

@Composable
private fun Cargando() {
    Column(
        Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
        verticalArrangement = Arrangement.spacedBy(24.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        AvatarChamba(72.dp)
        CircularProgressIndicator()
    }
}

/**
 * Con sesión, la app es el chat con Chamba. La ficha, el historial y tu búsqueda se abren encima, sin sacar el chat de
 * abajo: al volver sigue igual, con lo que estaba escribiendo.
 */
@Composable
private fun ConSesion(estado: Estado) = AnotaPostulaciones {
    val pila = estado.pila.toList()
    val contexto = LocalContext.current
    val scope = rememberCoroutineScope()
    LifecycleResumeEffect(Unit) {
        estado.alVolver()
        if (volvioDePostular(contexto)) scope.launch { pedirResenaSiToca(contexto) }
        onPauseOrDispose {}
    }
    PedirNotificaciones(estado)
    BackHandler(pila.isNotEmpty()) { estado.volver() }
    val foco = LocalFocusManager.current
    LaunchedEffect(pila.isEmpty()) {
        if (pila.isNotEmpty()) foco.clearFocus()
    }
    Box(Modifier.fillMaxSize()) {
        Chat(estado, if (pila.isEmpty()) Modifier else Modifier.clearAndSetSemantics {})
        AnimatedContent(
            targetState = pila,
            transitionSpec = {
                if (targetState.size >= initialState.size) {
                    (slideInHorizontally { it / 4 } + fadeIn()) togetherWith fadeOut(tween(90))
                } else {
                    fadeIn(tween(0)) togetherWith (slideOutHorizontally { it / 4 } + fadeOut())
                }
            },
            contentKey = { it.lastOrNull() },
            label = "pantallas",
        ) { lista ->
            when (lista.lastOrNull()) {
                Pantalla.Ficha -> Ficha(estado)
                Pantalla.Historial -> Historial(estado)
                Pantalla.Busqueda -> Busqueda(estado)
                null -> Spacer(Modifier.fillMaxSize())
            }
        }
    }
}

/**
 * Las notificaciones se piden cuando ya hay una búsqueda (antes no hay nada que avisar), y una sola vez: después se
 * activan desde la ficha.
 */
@Composable
private fun PedirNotificaciones(estado: Estado) {
    val pedir = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { estado.registrarPush() }
    val conPerfil = estado.yo?.perfil != null
    LaunchedEffect(conPerfil) {
        if (!conPerfil) return@LaunchedEffect
        if (Build.VERSION.SDK_INT >= 33 && estado.primeraVez("permiso_notificaciones")) {
            pedir.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            estado.registrarPush()
        }
    }
}
