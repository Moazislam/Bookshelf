import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

// PaddleOCR's runtime (src-tauri/src/ocr/engine.rs opens it from Rust). Only libonnxruntime.so is
// taken from Microsoft's AAR: as an `implementation` dependency it would also bring its Java
// binding and a telemetry ContentProvider that starts with the app. Keep the version's C API at or
// below the one the `ort` crate in Cargo.lock targets (ort 2.0.0-rc.15: ONNX Runtime 1.31).
val onnxRuntime: Configuration by configurations.creating
dependencies {
    onnxRuntime("com.microsoft.onnxruntime:onnxruntime-android:1.31.1@aar")
}
val onnxRuntimeLibs = layout.buildDirectory.dir("onnxruntime")
val extractOnnxRuntime = tasks.register<Sync>("extractOnnxRuntime") {
    from(zipTree(onnxRuntime.singleFile)) { include("jni/*/libonnxruntime.so") }
    into(onnxRuntimeLibs)
}
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }.configureEach {
    dependsOn(extractOnnxRuntime)
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "app.bookshelf.desktop"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "app.bookshelf.desktop"
        minSdk = 24
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
    packaging {
        // Deflate native libraries in the APK: libonnxruntime.so is 34 MB stored but 13 MB
        // compressed. Android extracts them once at install instead of mapping them from the APK.
        jniLibs.useLegacyPackaging = true
    }
    sourceSets.getByName("main").jniLibs.srcDir(onnxRuntimeLibs.get().dir("jni").asFile)
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
