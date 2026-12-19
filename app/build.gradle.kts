plugins {
    id("com.android.application")
}

val buildNumber = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()

android {
    namespace = "com.jomalier.basement"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.jomalier.basement"
        minSdk = 24
        targetSdk = 34
        versionCode = buildNumber
        versionName = "1.$buildNumber"
    }

    // Fixed key so every new build installs over the old one (data is kept).
    signingConfigs {
        create("release") {
            storeFile = file("basement.keystore")
            storePassword = "basementapp"
            keyAlias = "basement"
            keyPassword = "basementapp"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // Keeps the Kotlin libraries that ML Kit and AndroidX bring in on one version (avoids "Duplicate class" errors).
    implementation(platform("org.jetbrains.kotlin:kotlin-bom:1.8.22"))
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.core:core:1.13.1")
    // Free, on-device text reading for photos of handwritten lists (no internet, no account).
    implementation("com.google.mlkit:text-recognition:16.0.1")
}
