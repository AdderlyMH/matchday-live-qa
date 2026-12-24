package org.matchday.live.e2e.scenarios

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasClickAction
import org.matchday.live.e2e.harness.Env
import org.matchday.live.e2e.harness.MatchdayRule
import org.matchday.live.e2e.harness.Ui
import org.matchday.live.e2e.harness.waitForFocus
import org.matchday.live.e2e.harness.waitForText
import org.matchday.live.testkit.AdPollFrame
import org.matchday.live.testkit.AdToPoll
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** Expectations several scenarios share, written once. */
object Checks {
    /**
     * "poll-panel is visible within one frame of ad-overlay being hidden, and
     * never while ad-overlay is visible", read from the recorder's frame log by
     * [AdToPoll] (unit-tested in :testkit). Call it once poll-panel is on
     * screen. The recorder samples on its own frame callback, so this waits for
     * two more samples: the first has the poll, the second proves it is logged.
     */
    fun pollAppearsWithinOneFrameOfTheAdEnding(m: MatchdayRule) {
        val sampled = m.recorder.framesSampled()
        m.compose.waitUntil(Env.WAIT_MS) { m.recorder.framesSampled() >= sampled + 2 }
        val log =
            m.recorder.states().map {
                AdPollFrame(
                    it.frame,
                    ad = it.has("ad-overlay"),
                    poll = it.has("poll-panel"),
                )
            }
        assertNull(AdToPoll.problem(log), "poll-panel within one frame of ad-overlay being hidden, never with it")
    }

    /**
     * "poll-option--option-a has focus (on mobile, accessibility focus)":
     * input focus is on option A (D-pad and keyboard), option A is the first
     * control a screen reader reaches in the semantics traversal order, and the
     * polite live region (announcer) holds "Poll open: <question>".
     */
    fun firstOptionHasFocusAndIsReadFirst(m: MatchdayRule) {
        m.waitForFocus("poll-option--option-a")
        Ui.node(m.compose, "poll-option--option-a").assertIsFocused()
        val firstControl =
            m.compose
                .onAllNodes(hasClickAction())
                .fetchSemanticsNodes()
                .firstOrNull()
                ?.config
                ?.getOrNull(SemanticsProperties.TestTag)
        assertEquals("poll-option--option-a", firstControl, "the first control in traversal order")
        m.waitForText("announcer", "Poll open: Who will score next?")
    }
}
