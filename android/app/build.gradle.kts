plugins {
    id("com.android.application")
}

android {
    namespace = "com.pikot.android"
    compileSdk = 36
    ndkVersion = "29.0.14206865"

    defaultConfig {
        applicationId = "com.pikot.android"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "1.9.0"
        ndk { abiFilters += "arm64-v8a" }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = false
            // Sign with debug key if no release keystore is configured so sideload APKs install cleanly.
            signingConfig = signingConfigs.getByName("debug")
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
