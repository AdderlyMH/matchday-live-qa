package org.matchday.live.e2e

import androidx.compose.ui.test.junit4.accessibility.enableAccessibilityChecks
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.tryPerformAccessibilityChecks
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.matchday.live.e2e.harness.Env
import org.matchday.live.e2e.harness.MatchdayRule
import org.matchday.live.e2e.harness.waitForGone
import org.matchday.live.e2e.harness.waitForTag
import org.matchday.live.e2e.harness.waitForText

/**
 * R-11 on Android: the Accessibility Test Framework checks (touch target size,
 * colour contrast, labels, duplicate descriptions, traversal and the rest of
 * its default set) on the five states a member sees: pre-match, ad break,
 * poll open, results and reconnecting. Any reported error fails the test.
 * Titled with the risk id, not a scenario id: AXE-001 lists tv-web only.
 */
@RunWith(AndroidJUnit4::class)
class R11AccessibilityChecksTest {
    @get:Rule
    val m = MatchdayRule()

    @Before
    fun enableChecks() {
        m.compose.enableAccessibilityChecks()
    }

    private fun check() {
        m.compose.waitForIdle()
        m.compose.onRoot().tryPerformAccessibilityChecks()
    }

    @Test
    fun preMatchHasNoAccessibilityIssues() {
        m.start(Env.FULL_MATCH)
        m.waitForText("match-period", "Pre-match")
        check()
    }

    @Test
    fun adBreakHasNoAccessibilityIssues() {
        m.start(Env.VOTE_003)
        m.waitForTag("ad-overlay")
        check()
    }

    @Test
    fun pollOpenHasNoAccessibilityIssues() {
        val s = m.start(Env.VOTE_003)
        s.advanceTo(0)
        m.waitForTag("poll-panel")
        check()
    }

    @Test
    fun resultsHaveNoAccessibilityIssues() {
        val s = m.start(Env.VOTE_003)
        s.advanceTo(0)
        m.waitForTag("poll-panel")
        s.advanceTo(30000)
        m.waitForText("poll-results-label", "Results")
        check()
    }

    @Test
    fun reconnectingHasNoAccessibilityIssues() {
        m.start(Env.VOTE_003)
        m.net.down()
        m.waitForText("connection-banner", "Reconnecting...")
        check()
        m.net.up()
        m.waitForGone("connection-banner", Env.RECONNECT_WAIT_MS)
    }
}
