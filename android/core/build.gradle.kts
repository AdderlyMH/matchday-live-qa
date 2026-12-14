import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// :core is plain Kotlin on the JVM: no Android classes, so every rule is tested
// with fast JVM unit tests (JUnit 4 + kotlin.test + kotlinx-coroutines-test).
plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.android.lint)
    jacoco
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
    api(libs.kotlinx.coroutines.core)
    implementation(libs.kotlinx.serialization.json)

    testImplementation(libs.junit4)
    testImplementation(libs.kotlin.test.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}

jacoco {
    toolVersion = libs.versions.jacoco.get()
}

// The shared element id table, so ElementIdsTest can check that ElementIds
// matches it (the two must never drift).
val elementIdsFile = rootProject.layout.projectDirectory.file("../test-plan/element-ids.md")
// Main sources, so a test can prove the device wall clock is never read (R-05).
val mainSourceDir = layout.projectDirectory.dir("src/main/kotlin")

tasks.test {
    useJUnit()
    inputs.file(elementIdsFile).withPropertyName("elementIds")
    inputs.dir(mainSourceDir).withPropertyName("mainSources")
    systemProperty("matchday.elementIds", elementIdsFile.asFile.absolutePath)
    systemProperty("matchday.mainSources", mainSourceDir.asFile.absolutePath)
    finalizedBy(tasks.jacocoTestReport)
}

tasks.jacocoTestReport {
    dependsOn(tasks.test)
    reports {
        xml.required.set(true)
        html.required.set(true)
    }
}

// Coverage gate: 85 % of lines and branches, like the Node workspaces.
tasks.jacocoTestCoverageVerification {
    dependsOn(tasks.test)
    violationRules {
        rule {
            limit {
                counter = "LINE"
                value = "COVEREDRATIO"
                minimum = "0.85".toBigDecimal()
            }
            limit {
                counter = "BRANCH"
                value = "COVEREDRATIO"
                minimum = "0.85".toBigDecimal()
            }
        }
    }
}

tasks.check {
    dependsOn(tasks.jacocoTestCoverageVerification)
}

lint {
    abortOnError = true
    warningsAsErrors = false
}
