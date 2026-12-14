// :app is the Android application: MainActivity, MatchViewModel, the OkHttp
// transports and the Compose screen. Every rule lives in :core; this module
// only wires and draws. AGP 9 compiles Kotlin itself (built-in Kotlin), so the
// org.jetbrains.kotlin.android plugin is not applied.
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "org.matchday.live"
    // API 37.2: the newest stable platform AGP 9.5 supports. Compose 1.13
    // needs at least 37.1 (its AAR metadata says so).
    compileSdk {
        version =
            release(
                libs.versions.compile.sdk
                    .get()
                    .toInt(),
            ) {
                minorApiLevel =
                    libs.versions.compile.minor
                        .get()
                        .toInt()
            }
    }

    defaultConfig {
        applicationId = "org.matchday.live"
        minSdk =
            libs.versions.min.sdk
                .get()
                .toInt()
        targetSdk =
            libs.versions.target.sdk
                .get()
                .toInt()
        versionCode = 1
        versionName = "0.3.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Failure artifacts go through TestStorage and are pulled by AGP to
        // build/outputs/connected_android_test_additional_output (docs/adr/0008).
        testInstrumentationRunnerArguments["useTestStorageService"] = "true"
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

    buildFeatures {
        compose = true
        buildConfig = true
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = true
        checkDependencies = true
        // Accessibility checks are errors, not warnings.
        error +=
            setOf(
                "ContentDescription",
                "ClickableViewAccessibility",
                "LabelFor",
                "KeyboardInaccessibleWidget",
                "SpUsage",
                "SmallSp",
                "Accessibility",
            )
    }

    testOptions {
        unitTests.all {
            it.useJUnit()
            // CleartextConfigTest reads the manifests and network security config.
            it.inputs.dir("src").withPropertyName("appSources")
            it.systemProperty("matchday.appSrc", file("src").absolutePath)
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    implementation(project(":core"))

    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.okhttp)
    debugImplementation(libs.compose.ui.tooling)

    testImplementation(libs.junit4)
    testImplementation(libs.kotlin.test.junit)
    testImplementation(libs.kotlinx.coroutines.test)

    // Instrumented tests (phase 3B): one per shared scenario that lists android.
    androidTestImplementation(project(":testkit"))
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.compose.ui.test.junit4.accessibility)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.rules)
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.espresso)
    androidTestImplementation(libs.androidx.test.uiautomator)
    androidTestImplementation(libs.androidx.test.services.storage)
    androidTestImplementation(libs.kotlin.test.junit)
    androidTestUtil(libs.androidx.test.services)
    debugImplementation(libs.compose.ui.test.manifest)
}

// The name and sleep rules for androidTest sources run with :app's checks too.
tasks.named("check") {
    dependsOn(":testkit:verifyScenarioNames", ":testkit:verifyNoFixedSleeps")
}
