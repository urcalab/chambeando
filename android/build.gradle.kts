plugins {
    id("com.android.application") version "9.2.1" apply false
    // AGP 9 compila Kotlin por su cuenta; declarar el plugin de Kotlin fija su versión, que tiene que ser la misma
    // del compilador de Compose.
    id("org.jetbrains.kotlin.android") version "2.3.20" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.3.20" apply false
}
