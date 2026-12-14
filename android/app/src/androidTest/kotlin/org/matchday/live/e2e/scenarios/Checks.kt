package org.matchday.live.e2e.scenarios

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasClickAction
import org.matchday.live.e2e.harness.MatchdayRule
import org.matchday.live.e2e.harness.Ui
import org.matchday.live.e2e.harness.waitForFocus
import org.matchday.live.e2e.harness.waitForText
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Expectations several scenarios share, written once. */
object Checks {
    /**
     * "poll-panel is visible within one frame of ad-overlay being hidden, and
     * never while ad-overlay is visible": in the recorder's frame log, the first
     * frame without the ad overlay already has the poll panel (no frame shows
     * neither), and I1 (never both) is checked on every frame anyway.
     */
    fun pollAppearsInTheFrameTheAdEnds(m: MatchdayRule) {
        val states = m.recorder.states()
        val withAd = states.indexOfLast { it.has("ad-overlay") }
        assertTrue(withAd >= 0, "the recorder saw the ad overlay")
        val firstWithout = states.drop(withAd + 1).firstOrNull()
        assertTrue(firstWithout != null, "the recorder saw the frame after the ad")
        assertTrue(firstWithout.has("poll-panel"), "the first frame without ad-overlay has poll-panel: $firstWithout")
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
