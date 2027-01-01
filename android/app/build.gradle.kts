plugins {
    id("com.android.application")
}

val rootPackageJson = rootProject.file("../package.json")
val pkgVersionName = if (rootPackageJson.exists()) {
    Regex(""""version"\s*:\s*"([^"]+)"""").find(rootPackageJson.readText())?.groupValues?.get(1) ?: "1.0.0"
} else {
    "1.0.0"
}
val resolvedVersionCode = System.getenv("ANDROID_VERSION_CODE")?.toIntOrNull()?.coerceAtLeast(1) ?: 1

val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
val keystorePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
val keyAliasEnv = System.getenv("ANDROID_KEY_ALIAS")
val keyPasswordEnv = System.getenv("ANDROID_KEY_PASSWORD")
val hasReleaseSigning =
    !keystorePath.isNullOrBlank() &&
        file(keystorePath).exists() &&
        !keystorePassword.isNullOrBlank() &&
        !keyAliasEnv.isNullOrBlank() &&
        !keyPasswordEnv.isNullOrBlank()

android {
    namespace = "com.pikot.android"
    compileSdk = 36
    ndkVersion = "29.0.14206865"

    defaultConfig {
        applicationId = "com.pikot.android"
        minSdk = 29
        targetSdk = 36
        versionCode = resolvedVersionCode
        versionName = pkgVersionName
        ndk { abiFilters += "arm64-v8a" }
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(keystorePath!!)
                storePassword = keystorePassword
                keyAlias = keyAliasEnv
                keyPassword = keyPasswordEnv
            }
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = false
            // Use persistent release keystore when configured; fall back to debug key for local sideload builds.
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }

    externalNativeBuild {
        cmake { path = file("src/main/cpp/CMakeLists.txt") }
    }

    packaging {
        // Extract .so files to nativeLibraryDir on install: targetSdk 29+ allows exec() only there.
        jniLibs.useLegacyPackaging = true
        // Skip gh (~14 MB) in v1 APK.
        jniLibs.excludes += "**/libx_gh.so"
        dex.useLegacyPackaging = true
    }

    androidResources {
        noCompress += "zip"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
