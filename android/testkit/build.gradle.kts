import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// :testkit is the logic of the instrumented-test harness that does not need a
// device, in plain Kotlin on the JVM so it has fast unit tests: the control-API
// clients (StackClient, NetSwitchClient), the step timeline, the frame
// invariant checker, and the source rules behind verifyScenarioNames and
// verifyNoFixedSleeps. app/src/androidTest uses it (docs/adr/0008).
plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.android.lint)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
        allWarningsAsErrors.set(true)
    }
}

dependencies {
    implementation(libs.kotlinx.serialization.json)
    testImplementation(libs.junit4)
    testImplementation(libs.kotlin.test.junit)
}

tasks.test { useJUnit() }

lint {
    abortOnError = true
}

val androidTestSources = rootProject.layout.projectDirectory.dir("app/src/androidTest")
val scenariosDir = rootProject.layout.projectDirectory.dir("../test-plan/scenarios")

// FORMAT.md's name rule for Android scenario tests: method name and
// @Scenario annotation agree, and every scenario test is annotated.
val verifyScenarioNames =
    tasks.register<JavaExec>("verifyScenarioNames") {
        group = "verification"
        description =
            "Fails when an androidTest scenario test's @Scenario and method name disagree, or a scenario test has no @Scenario."
        classpath = sourceSets.main.get().runtimeClasspath
        mainClass.set("org.matchday.live.testkit.SourceRules")
        args("names", androidTestSources.asFile.path, scenariosDir.asFile.path)
        inputs.dir(androidTestSources)
        inputs.dir(scenariosDir)
    }

// CLAUDE.md rule 4: no fixed sleeps in instrumented tests.
val verifyNoFixedSleeps =
    tasks.register<JavaExec>("verifyNoFixedSleeps") {
        group = "verification"
        description = "Fails on Thread.sleep, SystemClock.sleep or delay( in androidTest sources."
        classpath = sourceSets.main.get().runtimeClasspath
        mainClass.set("org.matchday.live.testkit.SourceRules")
        args("sleeps", androidTestSources.asFile.path)
        inputs.dir(androidTestSources)
    }

tasks.check {
    dependsOn(verifyScenarioNames, verifyNoFixedSleeps)
}
