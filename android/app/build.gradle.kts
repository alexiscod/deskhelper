plugins {
    id("com.android.application")
}

// The launcher shell: a single Activity holding a WebView that shows the
// Desk Companion page. No AndroidX, no Kotlin, no dependencies, so it builds
// from the SDK alone.

android {
    namespace = "com.deskcompanion.shell"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.deskcompanion.shell"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "0.1"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
