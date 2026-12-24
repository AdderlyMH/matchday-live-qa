package org.matchday.live.e2e.scenarios

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.performClick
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
import org.matchday.live.e2e.harness.waitForFocus
import org.matchday.live.e2e.harness.waitForGone
import org.matchday.live.e2e.harness.waitForTag
import org.matchday.live.e2e.harness.waitForText
import org.matchday.live.testkit.Arrival
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * VOTE-003 (order: both): __a delivers same-tick events as emitted, __b in
 * reverse (poll_open, seq 2, reaches the app before ad_break_end, seq 1).
 *
 * Test names follow test-plan/FORMAT.md (VOTE_003_…__a), which ktlint's
 * naming rule rejects: hence the @Suppress.
 */
@Suppress("ktlint:standard:function-naming")
@RunWith(AndroidJUnit4::class)
class Vote003Test {
    @get:Rule
    val m = MatchdayRule()

    @Test
    @Scenario("VOTE-003")
    fun VOTE_003_pollOpensExactlyAsAdBreakEnds__a() = pollOpensExactlyAsAdBreakEnds(Arrival.AS_EMITTED, Overlay.V1)

    @Test
    @Scenario("VOTE-003")
    fun VOTE_003_pollOpensExactlyAsAdBreakEnds__b() =
        pollOpensExactlyAsAdBreakEnds(Arrival.REVERSED_WITHIN_TICK, Overlay.V1)

    // Parity runs (R-07, test-plan/FORMAT.md): the same steps with overlay.v2 on from the start.

    @Test
    @Scenario("VOTE-003")
    fun VOTE_003_pollOpensExactlyAsAdBreakEnds__a__overlay_v2() =
        pollOpensExactlyAsAdBreakEnds(Arrival.AS_EMITTED, Overlay.V2)

    @Test
    @Scenario("VOTE-003")
    fun VOTE_003_pollOpensExactlyAsAdBreakEnds__b__overlay_v2() =
        pollOpensExactlyAsAdBreakEnds(Arrival.REVERSED_WITHIN_TICK, Overlay.V2)

    private fun pollOpensExactlyAsAdBreakEnds(
        arrival: Arrival,
        overlay: Overlay,
    ) {
        val variant = if (arrival == Arrival.AS_EMITTED) "a" else "b"
        val s = m.start(Env.VOTE_003, arrival = arrival, overlay = overlay, traced = Traced("VOTE-003", variant))
        assertTrue(m.exists("ad-overlay"), "the ad break plays at scenario start")

        // t+0ms ad_break_end and poll_open, same tick, in the session's arrival order
        val emitted = s.advanceTo(0)
        assertEquals(listOf("ad_break_end", "poll_open"), emitted.map { it.type }, "seq order never changes")
        m.waitForGone("ad-overlay")
        m.waitForText("player-state", "playing")
        m.waitForTag("poll-panel")
        Checks.pollAppearsWithinOneFrameOfTheAdEnding(m)
        listOf("a", "b", "c").forEach { assertTrue(m.exists("poll-option--option-$it"), "option $it is shown") }
        Checks.firstOptionHasFocusAndIsReadFirst(m)
        assertEquals("0:30", m.text("poll-countdown"), "the countdown by the server clock (manual mode: frozen at t+0)")
        assertEquals(1, m.count("poll-panel"), "exactly one poll panel")

        // t+2000ms DOWN (mobile: the test taps option-b directly, as the scenario says)
        s.advanceTo(2000)
        // t+2100ms OK (mobile: tap)
        s.advanceTo(2100)
        m.votes.hold()
        s.tap("poll-option--option-b")
        m.compose.waitUntil(Env.WAIT_MS) { m.votes.held() == 1 }
        m.waitForText("poll-vote-status", "Vote sent")
        m.votes.release()
        m.waitForText("poll-vote-status", "Voted")
        val counted = m.stack.votes().filter { it.memberId == "member-a" }
        assertEquals(listOf("poll-1" to "option-b"), counted.map { it.pollId to it.optionId })

        // t+30000ms poll_close
        s.advanceTo(30000)
        m.waitForText("poll-results-label", "Results")
        listOf("a", "b", "c").forEach {
            val node = Ui.node(m.compose, "poll-option--option-$it").fetchSemanticsNode()
            assertFalse(SemanticsActions.OnClick in node.config, "poll-option--option-$it can no longer be selected")
        }
        m.waitForFocus("poll-dismiss") // focus moves to a visible element (FocusPlan: poll-dismiss)
    }
}
