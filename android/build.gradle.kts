// Root build: plugin versions come from gradle/libs.versions.toml. Declaring the
// Kotlin JVM plugin here puts the pinned Kotlin Gradle Plugin on the build
// classpath, so the Android module's built-in Kotlin (AGP 9) uses the same
// Kotlin version as :core.
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.jvm) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.android.lint) apply false
    alias(libs.plugins.spotless)
}

val ktlintVersion = libs.versions.ktlint.get()

spotless {
    kotlin {
        target("core/src/**/*.kt", "app/src/**/*.kt", "testkit/src/**/*.kt")
        ktlint(ktlintVersion)
    }
    kotlinGradle {
        target("*.gradle.kts", "core/*.gradle.kts", "app/*.gradle.kts", "testkit/*.gradle.kts")
        ktlint(ktlintVersion)
    }
}
