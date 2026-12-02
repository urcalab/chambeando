package com.holachamba.app

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject

private val tipos = mapOf("practica" to "Práctica", "part_time" to "Part-time", "full_time" to "Jornada completa")
private val modalidades = mapOf("presencial" to "Presencial", "hibrido" to "Híbrido", "remoto" to "Remoto")

private fun JSONObject.lista(clave: String, nombres: Map<String, String> = emptyMap()): String {
    val a = optJSONArray(clave) ?: return ""
    return List(a.length()) { a.optString(it).let { v -> nombres[v] ?: v } }.joinToString(", ")
}

/** Lo que Chamba tiene guardado de la búsqueda, en palabras simples; lo que no está, no va. */
private fun filas(p: JSONObject): List<Pair<String, String>> = listOf(
    "Qué buscas" to p.texto("resumen").orEmpty(),
    "Estudios" to p.texto("estudios").orEmpty(),
    "Primer trabajo" to when (p.opt("primer_trabajo")) {
        true -> "Sí"
        false -> "No, ya he trabajado"
        else -> ""
    },
    "Tipo de trabajo" to p.lista("tipos", tipos),
    "Cargos" to p.lista("cargos"),
    "Dónde" to listOf(p.lista("regiones"), p.lista("comunas")).filter { it.isNotEmpty() }.joinToString(" · "),
    "Modalidad" to p.lista("modalidades", modalidades),
    "Sueldo mínimo" to (p.texto("sueldo_minimo")?.let { "$$it" } ?: ""),
    "No quieres" to p.lista("excluir"),
).filter { it.second.isNotEmpty() }

/** Tu búsqueda: lo que Chamba tiene guardado. Se cambia hablando con Chamba, así que el botón vuelve al chat. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Busqueda(estado: Estado) {
    val scope = rememberCoroutineScope()
    var recargando by remember { mutableStateOf(false) }
    val perfil = estado.yo?.perfil
    // La barra toma color cuando el contenido pasa por debajo, como en las apps de Android.
    val barra = TopAppBarDefaults.pinnedScrollBehavior()
    Scaffold(
        Modifier.nestedScroll(barra.nestedScrollConnection),
        topBar = { TopAppBar(title = { Text("Tu búsqueda") }, navigationIcon = { Volver(estado::volver) }, scrollBehavior = barra) },
        snackbarHost = { SnackbarHost(LocalAvisos.current) },
    ) { relleno ->
        PullToRefreshBox(
            isRefreshing = recargando,
            onRefresh = {
                scope.launch {
                    recargando = true
                    estado.refrescar()
                    recargando = false
                }
            },
            modifier = Modifier.padding(relleno).fillMaxSize(),
        ) {
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
            ) {
                Surface(Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.tarjeta, shape = RoundedCornerShape(20.dp)) {
                    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 16.dp)) {
                        if (perfil == null) {
                            Text(
                                "Todavía no le cuentas a Chamba qué buscas",
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                "Con lo que le cuentes (qué estudias o quieres hacer, qué tipo de trabajo y dónde), revisa " +
                                    "cada hora los portales y te avisa cuando aparece algo para ti.",
                                Modifier.padding(top = 8.dp, bottom = 16.dp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        } else {
                            for ((titulo, valor) in filas(perfil)) {
                                Text(titulo, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(valor, Modifier.padding(top = 2.dp), style = MaterialTheme.typography.bodyLarge)
                                Spacer(Modifier.height(14.dp))
                            }
                        }
                        OutlinedButton(onClick = estado::alChat) {
                            Icon(painterResource(R.drawable.ic_chat_bubble), null, Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(if (perfil == null) "Hablar con Chamba" else "Cambiarla con Chamba")
                        }
                    }
                }
            }
        }
    }
}
