pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // El SDK de Vatio se publica en JitPack desde los tags de github.com/vatio-ai/android.
        maven("https://jitpack.io") { content { includeGroup("com.github.vatio-ai") } }
    }
}

rootProject.name = "chamba"
include(":app")
