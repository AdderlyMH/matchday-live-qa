package org.matchday.live.e2e.scenarios

import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.pressKey
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.matchday.live.e2e.harness.Env
import org.matchday.live.e2e.harness.MatchdayRule
import org.matchday.live.e2e.harness.Overlay
import org.matchday.live.e2e.harness.Scenario
import org.matchday.live.e2e.harness.Traced
import org.matchday.live.e2e.harness.Ui
import org.matchday.live.e2e.harness.waitForFeedItem
import org.matchday.live.e2e.harness.waitForFocus
import org.matchday.live.e2e.harness.waitForGone
import org.matchday.live.e2e.harness.waitForTag
import org.matchday.live.e2e.harness.waitForText
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** FLAG-001 (kill switch) and FOCUS-001 (focus through open, keys, Back, close, dismiss). *
 * Test names follow test-plan/FORMAT.md (VOTE_003_…__a), which ktlint's
 * naming rule rejects: hence the @Suppress.
 */
@Suppress("ktlint:standard:function-naming")
@RunWith(AndroidJUnit4::class)
class FlagAndFocusTests {
    @get:Rule
    val m = MatchdayRule()

    @Test
    @Scenario("FLAG-001")
    fun FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting() = pollsKillSwitch(Overlay.V1)

    @Test
    @Scenario("FLAG-001")
    fun FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting__overlay_v2() = pollsKillSwitch(Overlay.V2)

    private fun pollsKillSwitch(overlay: Overlay) {
        val s = m.start(Env.VOTE_003, overlay = overlay, traced = Traced("FLAG-001"))

        // t+0ms ad_break_end, poll_open
        s.advanceTo(0)
        m.waitForGone("ad-overlay")
        m.waitForTag("poll-panel")
        m.waitForFocus("poll-option--option-a")

        // t+5000ms flag_change polls.enabled=false (PUT /control/flags/polls.enabled)
        s.advanceTo(5000)
        s.setFlag("polls.enabled", false)
        m.wire.waitFor(m.compose, "\"name\":\"polls.enabled\"") // the app received flag_change
        m.waitForGone("poll-panel") // no restart, no reload: the same activity
        assertTrue(s.isResumed())
        listOf(
            "a",
            "b",
            "c",
        ).forEach { assertFalse(m.exists("poll-option--option-$it"), "no poll-option--option-$it exists") }
        m.waitForFocus("feed-list") // focus lands on a visible element; I2 checks it was never lost

        // t+6000ms OK (mobile: there is no option left to tap, which the step above checks)
        s.advanceTo(6000)
        assertTrue(m.stack.votes().none { it.memberId == "member-a" }, "vote-service has no vote from member-a")
        assertFalse(m.exists("poll-vote-status"))

        // t+30000ms poll_close: the panel stays hidden (the kill switch is still off)
        val close = s.advanceTo(30000).single { it.type == "poll_close" } // evt-0004: the flag change was evt-0003
        m.waitForFeedItem(close.id) // the app applied poll_close
        assertFalse(m.exists("poll-panel"))
        assertFalse(m.exists("poll-results-label"))
    }

    @OptIn(ExperimentalTestApi::class)
    private fun press(
        s: MatchdayRule.Session,
        key: Key,
    ) = s.act("press $key") {
        // A hardware D-pad key, sent to the element that has focus.
        m.compose.onNode(isFocused(), useUnmergedTree = true).performKeyInput { pressKey(key) }
    }

    @Test
    @Scenario("FOCUS-001")
    fun FOCUS_001_focusFollowsThePollAndIsNeverLost() = focusFollowsThePoll(Overlay.V1)

    @Test
    @Scenario("FOCUS-001")
    fun FOCUS_001_focusFollowsThePollAndIsNeverLost__overlay_v2() = focusFollowsThePoll(Overlay.V2)

    private fun focusFollowsThePoll(overlay: Overlay) {
        val s = m.start(Env.VOTE_003, overlay = overlay, traced = Traced("FOCUS-001"))
        m.waitForFocus("feed-list") // precondition: the ad break plays, focus is on feed-list

        // t+0ms ad_break_end
        s.advanceTo(0) // also emits poll_open (same tick)
        m.waitForGone("ad-overlay")
        assertNotNull(Ui.focusedTag(m.compose), "focus is on a visible element")

        // t+0ms poll_open
        m.waitForTag("poll-panel")
        Checks.firstOptionHasFocusAndIsReadFirst(m)

        // t+2000ms DOWN
        s.advanceTo(2000)
        press(s, Key.DirectionDown)
        m.waitForFocus("poll-option--option-b")

        // t+2100ms DOWN
        s.advanceTo(2100)
        press(s, Key.DirectionDown)
        m.waitForFocus("poll-option--option-c")

        // t+2200ms UP
        s.advanceTo(2200)
        press(s, Key.DirectionUp)
        m.waitForFocus("poll-option--option-b")

        // t+2300ms BACK: the app stays on the match screen and focus stays on a visible element
        s.advanceTo(2300)
        s.act("back") { Espresso.pressBack() }
        m.compose.waitForIdle()
        assertTrue(s.isResumed(), "BACK did not leave the match screen")
        assertTrue(m.exists("app-root"))
        val focused = Ui.focusedTag(m.compose)
        assertNotNull(focused, "focus is on a visible element after BACK")
        assertTrue(m.exists(focused))

        // t+30000ms poll_close
        s.advanceTo(30000)
        m.waitForText("poll-results-label", "Results")
        m.waitForFocus("poll-dismiss")

        // t+30100ms OK on poll-dismiss (the D-pad centre key activates the focused button)
        s.advanceTo(30100)
        press(s, Key.DirectionCenter)
        m.waitForGone("poll-panel")
        m.waitForFocus("feed-list")
        assertEquals("feed-list", Ui.focusedTag(m.compose))
    }
}
