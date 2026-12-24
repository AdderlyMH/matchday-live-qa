package org.matchday.live.e2e.scenarios

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.matchday.live.e2e.harness.Env
import org.matchday.live.e2e.harness.MatchdayRule
import org.matchday.live.e2e.harness.Overlay
import org.matchday.live.e2e.harness.ParityTracer
import org.matchday.live.e2e.harness.Scenario
import org.matchday.live.e2e.harness.StepLog
import org.matchday.live.e2e.harness.Traced
import org.matchday.live.e2e.harness.waitForFocus
import org.matchday.live.e2e.harness.waitForGone
import org.matchday.live.e2e.harness.waitForTag
import org.matchday.live.e2e.harness.waitForText
import org.matchday.live.testkit.collapseRepeats
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * PARITY-001 (R-07, R-06, R-01; docs/adr/0015): overlay.v2 flips during an ad
 * break and with the poll open, and nothing a member sees changes. The flips
 * are live-sim timeline events (parity-001-overlay-flip-mid-ad). Run from
 * both starting versions: from v1 every flip swaps the overlay (1, 2, 1, 2);
 * from v2 the first flip changes nothing (2, 2, 1, 2), and the two runs'
 * traces are a parity pair like any other.
 *
 * Test names follow test-plan/FORMAT.md, which ktlint's naming rule rejects:
 * hence the @Suppress.
 */
@Suppress("ktlint:standard:function-naming")
@RunWith(AndroidJUnit4::class)
class ParityTests {
    @get:Rule
    val m = MatchdayRule()

    @Test
    @Scenario("PARITY-001")
    fun PARITY_001_overlayFlipsMidAdBreakAndNothingTheMemberSeesChanges() = flipsMidShow(Overlay.V1)

    @Test
    @Scenario("PARITY-001")
    fun PARITY_001_overlayFlipsMidAdBreakAndNothingTheMemberSeesChanges__overlay_v2() = flipsMidShow(Overlay.V2)

    /** What the screen shows, without the overlay version (allowed difference AD-003). */
    private fun ParityTracer.seen() = capture().copy(overlayVersion = null)

    /** Advances to [atMs] (a flag_change), then waits until [version] is drawn and the app has the new time. */
    private fun flip(
        s: MatchdayRule.Session,
        atMs: Long,
        version: Int,
    ) {
        val emitted = s.advanceTo(atMs)
        assertEquals(listOf("flag_change"), emitted.map { it.type })
        m.wire.waitFor(m.compose, "\"seq\":${emitted.single().seq},")
        m.compose.waitUntil(Env.WAIT_MS) { m.overlayVersion() == version && m.tap.lastTimeAnswerMs == atMs }
        m.compose.waitForIdle()
        val (requests, sockets) = s.tracer!!.pending()
        assertEquals(emptyList(), requests, "a flip sends no request")
        assertEquals(emptyList(), sockets, "a flip opens no connection")
        StepLog.i("overlay v$version drawn after the flip at t+${atMs}ms")
    }

    private fun flipsMidShow(start: Overlay) {
        val s = m.start(Env.PARITY_001, overlay = start, traced = Traced("PARITY-001"))
        val tracer = s.tracer!!
        val ready = m.recorder.framesSampled()
        assertTrue(m.exists("ad-overlay"), "the ad break plays at scenario start")
        assertEquals("ad", m.text("player-state"))
        m.waitForFocus("feed-list")
        val atStart = tracer.seen()

        // t+2000ms flag_change overlay.v2 on (seq 1), mid ad break: nothing a member sees changes.
        flip(s, 2000, version = 2)
        assertEquals(atStart, tracer.seen(), "after overlay.v2 went on mid ad break")

        // t+4000ms flag_change overlay.v2 off (seq 2), the kill switch: the state before the first flip.
        flip(s, 4000, version = 1)
        assertEquals(atStart, tracer.seen(), "after the kill switch")

        // t+6000ms ad_break_end and poll_open (seq 3, 4), same tick.
        s.advanceTo(6000)
        m.waitForGone("ad-overlay")
        m.waitForText("player-state", "playing")
        m.waitForTag("poll-panel")
        Checks.pollAppearsWithinOneFrameOfTheAdEnding(m)
        Checks.firstOptionHasFocusAndIsReadFirst(m)
        assertEquals("0:30", m.text("poll-countdown"))
        val open = tracer.seen()

        // t+8000ms flag_change overlay.v2 on (seq 5), with the poll open and focused.
        flip(s, 8000, version = 2)
        m.waitForFocus("poll-option--option-a")
        // The only change: two seconds passed, so the countdown says 0:28 (the server clock, R-05).
        val countdown = open.elements.getValue("poll-countdown")
        val expected = open.copy(elements = open.elements + ("poll-countdown" to countdown.copy(text = "0:28")))
        assertEquals(expected, tracer.seen(), "after overlay.v2 went on with the poll open")

        // The whole show, frame by frame (the recorder checks I1-I4 on every frame too).
        // The recorder logs a state only when it changes: start from the one on screen when the test began.
        val states = m.recorder.states()
        val frames =
            states.filter { it.frame > ready }.let { after ->
                listOfNotNull(
                    states.lastOrNull {
                        it.frame <=
                            ready
                    },
                ) +
                    after
            }
        val drawn = collapseRepeats(frames.mapNotNull { it.overlay })
        val expectedDrawn = if (start == Overlay.V1) listOf(1, 2, 1, 2) else listOf(2, 1, 2)
        assertEquals(expectedDrawn, drawn, "the overlay drawn, frame by frame")
        // Between the ad and the poll one frame may show neither (R-01, "within one frame"): bounded at t+6000 above.
        val untilTheAdEnds = frames.take(frames.indexOfLast { it.has("ad-overlay") } + 1)
        assertTrue(untilTheAdEnds.isNotEmpty(), "the show starts with ad-overlay")
        assertTrue(untilTheAdEnds.all { it.has("ad-overlay") }, "ad-overlay is on every frame until it ends")
        assertEquals(
            listOf("feed-list", "poll-option--option-a"),
            collapseRepeats(frames.mapNotNull { it.focused }),
            "focus moved exactly once",
        )
        assertEquals(
            listOf("Poll open: Who will score next?"),
            frames.map { it.announcer }.filter { it.isNotEmpty() }.distinct(),
        )
        assertEquals(1, collapseRepeats(frames.map { it.announcer }).count { it.isNotEmpty() }, "announced once")
        assertTrue(m.stack.votes().none { it.memberId == s.member }, "a flip sends no vote")
    }
}
