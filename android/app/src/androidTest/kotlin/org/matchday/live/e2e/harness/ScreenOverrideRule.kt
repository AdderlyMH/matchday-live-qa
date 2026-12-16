package org.matchday.live.e2e.harness

import android.os.ParcelFileDescriptor
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.rules.TestRule
import org.junit.runner.Description
import org.junit.runners.model.Statement

/**
 * Runs a test on a different screen: `wm size`, `wm density` and, if given, the
 * font scale, set through UiAutomation's shell before the test starts the app,
 * and restored afterwards (also when the test fails). It changes the real
 * window, so the real MainActivity lays out exactly as on a device of that
 * size: the CI emulator is 320x640 at 160 dpi (docs/adr/0009).
 *
 * Defaults come from instrumentation arguments, so other sizes can be tried
 * without code changes: `-e screen 240x400@120 -e fontScale 2.0`.
 * android/run-instrumented.mjs also resets size and density at the end of a
 * run, in case the test process died before restoring them.
 */
class ScreenOverrideRule(
    private val screen: String = InstrumentationRegistry.getArguments().getString("screen") ?: CI_SCREEN,
    private val fontScale: String? = InstrumentationRegistry.getArguments().getString("fontScale"),
) : TestRule {
    private fun shell(command: String): String =
        InstrumentationRegistry
            .getInstrumentation()
            .uiAutomation
            .executeShellCommand(command)
            .let { fd -> ParcelFileDescriptor.AutoCloseInputStream(fd).use { it.readBytes().decodeToString() } }

    override fun apply(
        base: Statement,
        description: Description,
    ): Statement =
        object : Statement() {
            override fun evaluate() {
                val match =
                    Regex("""^(\d+)x(\d+)@(\d+)$""").matchEntire(screen) ?: error("screen must be WxH@dpi, got $screen")
                val (width, height, dpi) = match.destructured
                val savedFontScale = shell("settings get system font_scale").trim()
                // Restore what was there before (an override set by the caller included), not the physical size.
                val savedSize = Regex("""Override size: (\d+x\d+)""").find(shell("wm size"))?.groupValues?.get(1)
                val savedDensity = Regex("""Override density: (\d+)""").find(shell("wm density"))?.groupValues?.get(1)
                // The override if there is one (listed last), else the physical value.
                val current =
                    Regex(
                        """(?:Override|Physical) size: (\d+x\d+)""",
                    ).findAll(shell("wm size")).last().groupValues[1]
                val currentDpi =
                    Regex(
                        """(?:Override|Physical) density: (\d+)""",
                    ).findAll(shell("wm density")).last().groupValues[1]
                if (current == "${width}x$height" && currentDpi == dpi && fontScale == null) {
                    // Already this screen (the CI emulator): no display change at all, so the
                    // launcher cannot crash on it (phase 3D finding).
                    StepLog.i("screen already ${width}x$height @ $dpi dpi: unchanged")
                    base.evaluate()
                    return
                }
                try {
                    shell("wm size ${width}x$height")
                    shell("wm density $dpi")
                    fontScale?.let { shell("settings put system font_scale $it") }
                    val size = shell("wm size")
                    check("Override size: ${width}x$height" in size) { "wm size did not apply: $size" }
                    StepLog.i("screen ${width}x$height @ $dpi dpi, font scale ${fontScale ?: savedFontScale}")
                    base.evaluate()
                } finally {
                    shell(if (savedSize != null) "wm size $savedSize" else "wm size reset")
                    shell(if (savedDensity != null) "wm density $savedDensity" else "wm density reset")
                    if (fontScale != null) {
                        if (savedFontScale == "null" || savedFontScale.isEmpty()) {
                            shell("settings delete system font_scale")
                        } else {
                            shell("settings put system font_scale $savedFontScale")
                        }
                    }
                }
            }
        }

    companion object {
        /** The CI emulator's screen (reactivecircus/android-emulator-runner default AVD). */
        const val CI_SCREEN = "320x640@160"
    }
}
