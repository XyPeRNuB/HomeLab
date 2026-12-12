plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Release signing: set HOMELAB_KEYSTORE (path), HOMELAB_KEYSTORE_PASSWORD, HOMELAB_KEY_ALIAS and
// HOMELAB_KEY_PASSWORD (CI reads them from repository secrets). Without them, build the debug APK.
val ks = System.getenv("HOMELAB_KEYSTORE")

android {
    namespace = "app.homelab"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.homelab.client"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        // no server built in: the app asks for it and trusts its certificate after showing the fingerprint
        buildConfigField("String", "DEFAULT_LAN", "\"\"")
        buildConfigField("String", "DEFAULT_TS", "\"\"")
        buildConfigField("String", "DEFAULT_USER", "\"\"")
        buildConfigField("String", "DEFAULT_PIN", "\"\"")
    }

    signingConfigs {
        create("release") {
            if (ks != null) {
                storeFile = file(ks)
                storePassword = System.getenv("HOMELAB_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("HOMELAB_KEY_ALIAS")
                keyPassword = System.getenv("HOMELAB_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (ks != null) signingConfig = signingConfigs.getByName("release")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
}
