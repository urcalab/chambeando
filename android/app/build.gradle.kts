import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Fuera de git (README.md): la llave de subida de Urcalab y los datos del proyecto de Firebase.
fun propiedades(nombre: String) = Properties().apply {
    val archivo = rootProject.file(nombre)
    if (archivo.exists()) archivo.inputStream().use { load(it) }
}
val firma = propiedades("key.properties")
val firebase = propiedades("firebase.properties")

android {
    namespace = "com.holachamba.app"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.holachamba.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 7
        versionName = "1.2.1"
        // Sin firebase.properties quedan vacíos y la app funciona sin notificaciones (Push.kt).
        for (clave in listOf("applicationId", "apiKey", "projectId", "gcmSenderId")) {
            buildConfigField("String", "FIREBASE_" + clave.uppercase(), "\"${firebase.getProperty(clave, "")}\"")
        }
    }

    // La app está en español: fuera las traducciones de las librerías.
    androidResources {
        localeFilters += "es"
    }

    signingConfigs {
        if (firma.containsKey("storeFile")) {
            create("urcalab") {
                storeFile = rootProject.file(firma.getProperty("storeFile"))
                storePassword = firma.getProperty("storePassword")
                keyAlias = firma.getProperty("keyAlias")
                keyPassword = firma.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            // El backend local desde el emulador (10.0.2.2 es el Mac); otro con -PapiUrl=...
            val api = providers.gradleProperty("apiUrl").getOrElse("http://10.0.2.2:8788")
            buildConfigField("String", "API_URL", "\"$api\"")
        }
        release {
            buildConfigField("String", "API_URL", "\"https://chambeando.urcalab.com\"")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            // Sin key.properties firma con la llave de debug: sirve para probar, no para subir a Play.
            signingConfig = signingConfigs.findByName("urcalab") ?: signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        // Lo que solo usan kotlin-reflect y las herramientas de depuración: la app no los lee.
        resources.excludes += listOf("DebugProbesKt.bin", "META-INF/*.version", "kotlin-tooling-metadata.json", "**/*.kotlin_builtins")
    }
}

dependencies {
    implementation("com.github.vatio-ai:android:0.3.0")
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    // La 26 pide Google Play services de fines de 2026 y en teléfonos sin actualizar no registra; la 25 pide los de
    // hace años y el token es el mismo para el backend.
    implementation("com.google.firebase:firebase-messaging:25.0.1")
    implementation("com.android.installreferrer:installreferrer:2.2")
    // La reseña de Google Play dentro de la app (Resena.kt).
    implementation("com.google.android.play:review:2.0.2")
    // Firebase trae androidx.fragment 1.1.0, que Google Play marca como desactualizada.
    implementation("androidx.fragment:fragment:1.8.5")
}
