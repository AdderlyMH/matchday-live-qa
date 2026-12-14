package org.matchday.live.e2e.harness

import android.graphics.Bitmap
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.services.storage.TestStorage
import androidx.test.uiautomator.UiDevice
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import java.io.OutputStream

/**
 * On failure, saves what is needed to triage without a rerun, under
 * `failures/<method name, at most 60 characters>/` in TestStorage. AGP pulls TestStorage to
 * `app/build/outputs/connected_android_test_additional_output/`, and
 * `npm run android:test:instrumented` copies it to reports/android/failures/:
 * screenshot.png, hierarchy.xml (UI Automator dump), logcat.txt, error.txt,
 * control-calls.txt, frames.txt (recorder states and violations), votes.txt.
 * Saving is best effort: a failure while saving never hides the test failure.
 */
class FailureArtifacts(
    private val context: () -> ArtifactSources?,
) : TestWatcher() {
    data class ArtifactSources(
        val controlCalls: List<String>,
        val frames: List<String>,
        val votes: List<String>,
    )

    override fun failed(
        e: Throwable,
        description: Description,
    ) {
        // The method name only, capped at 60 characters: AGP pulls TestStorage under a long build
        // path, and Windows refuses paths over 260 characters (found in phase 3B).
        val dir = "failures/${description.methodName.take(60)}"
        val storage = TestStorage()

        fun save(
            name: String,
            write: (OutputStream) -> Unit,
        ) {
            try {
                storage.openOutputFile("$dir/$name").use(write)
            } catch (saving: Exception) {
                e.addSuppressed(saving) // never hides the test failure; shows in error.txt of later files
            }
        }
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        save("error.txt") { it.write(e.stackTraceToString().toByteArray()) }
        save(
            "screenshot.png",
        ) { out -> instrumentation.uiAutomation.takeScreenshot()?.compress(Bitmap.CompressFormat.PNG, 100, out) }
        save("hierarchy.xml") { UiDevice.getInstance(instrumentation).dumpWindowHierarchy(it) }
        save("logcat.txt") { out ->
            instrumentation.uiAutomation.executeShellCommand("logcat -d -v time -t 3000").use { fd ->
                android.os.ParcelFileDescriptor
                    .AutoCloseInputStream(fd)
                    .use { it.copyTo(out) }
            }
        }
        val sources = runCatching { context() }.getOrNull() ?: return
        save("control-calls.txt") { it.write(sources.controlCalls.joinToString("\n").toByteArray()) }
        save("frames.txt") { it.write(sources.frames.joinToString("\n").toByteArray()) }
        save("votes.txt") { it.write(sources.votes.joinToString("\n").toByteArray()) }
    }
}
