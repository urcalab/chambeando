package com.holachamba.app

import android.app.Application
import android.content.Context

class App : Application() {
    lateinit var estado: Estado
        private set

    override fun onCreate() {
        super.onCreate()
        Push.iniciar(this)
        estado = Estado(this)
    }
}

/** El estado de la app, desde cualquier pantalla, servicio o receptor. */
val Context.estado: Estado get() = (applicationContext as App).estado
