package org.matchday.live.e2e.harness

import android.os.ParcelFileDescriptor
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until

/**
 * Closes a system error dialog ("<app> keeps stopping", "<app> isn't
 * responding") that holds window focus before a session starts. Such a dialog
 * belongs to ANOTHER app (on the Pixel_10_Pro image the system launcher
 * crashes when the display size changes: phase 3D), but it takes focus from
 * our window, and Espresso's pressBack then fails. Every dialog closed is
 * logged (MatchdayE2E), so it stays visible in the logs and artifacts.
 */
object SystemDialogs {
    private val ERROR_WINDOW =
        Regex("""mCurrentFocus=Window\{[^}]*\b(Application Error|Application Not Responding): ([^}\s]+)""")

    private fun focusedWindow(): String =
        InstrumentationRegistry
            .getInstrumentation()
            .uiAutomation
            .executeShellCommand("dumpsys window displays") // the section that prints mCurrentFocus
            .let { fd -> ParcelFileDescriptor.AutoCloseInputStream(fd).use { it.readBytes().decodeToString() } }
            .lineSequence()
            .firstOrNull { "mCurrentFocus=" in it }
            .orEmpty()

    fun closeErrorDialogs() {
        val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        repeat(3) {
            val match = ERROR_WINDOW.find(focusedWindow()) ?: return
            val button = device.findObject(By.text("Close app")) ?: device.findObject(By.text("Wait"))
            StepLog.i(
                "system dialog has focus: ${match.groupValues[1]} for ${match.groupValues[2]}; closing it (${button?.text ?: "BACK"})",
            )
            if (button != null) button.click() else device.pressBack()
            device.wait(Until.gone(By.text("Close app")), Env.WAIT_MS)
        }
    }
}
