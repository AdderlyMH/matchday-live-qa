package org.matchday.live.testkit

import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/**
 * The recorder logs a frame only when it differs from the one before, so the
 * frame numbers, not the number of entries, say how long a state lasted.
 */
class AdToPollTest {
    private fun ad(frame: Long) = AdPollFrame(frame, ad = true, poll = false)

    private fun neither(frame: Long) = AdPollFrame(frame, ad = false, poll = false)

    private fun poll(frame: Long) = AdPollFrame(frame, ad = false, poll = true)

    private fun both(frame: Long) = AdPollFrame(frame, ad = true, poll = true)

    @Test
    fun `R-01 the poll in the frame the ad ends follows the rule`() {
        assertNull(AdToPoll.problem(listOf(ad(10), poll(139))))
    }

    /**
     * CI run 51620649464, attempt 1: PARITY-001 failed on frame 139, which had
     * neither. ad_break_end and poll_open are two messages, and a frame can
     * come between them (MatchStoreTest, R-01). The record does not say which
     * frame had the poll; 140 is the latest the rule allows.
     */
    @Test
    fun `R-01 one frame with neither, then the poll, is within one frame`() {
        assertNull(AdToPoll.problem(listOf(ad(10), neither(139), poll(140))))
    }

    @Test
    fun `R-01 two frames with neither break the rule, also when the log has one entry for both`() {
        val expected = "poll-panel came 2 frames after the first frame without ad-overlay (at most 1): frames 139 to 141"
        assertEquals(expected, AdToPoll.problem(listOf(ad(10), neither(139), poll(141))))
        assertEquals(expected, AdToPoll.problem(listOf(ad(10), neither(139), neither(140), poll(141))))
    }

    @Test
    fun `R-01 the ad and the poll together break the rule, whatever comes after`() {
        val expected = "ad-overlay and poll-panel are both on frame 139"
        assertEquals(expected, AdToPoll.problem(listOf(ad(10), both(139), poll(140))))
        assertEquals(expected, AdToPoll.problem(listOf(ad(10), both(139), ad(140), poll(141))))
        assertEquals(expected, AdToPoll.problem(listOf(both(139))))
    }

    @Test
    fun `R-01 a log without the ad, or without the poll after it, proves nothing and fails`() {
        assertEquals("the recorder never saw ad-overlay", AdToPoll.problem(listOf(neither(1), poll(2))))
        assertEquals("the recorder saw no poll-panel after ad-overlay", AdToPoll.problem(listOf(ad(10), neither(139))))
        assertEquals("the recorder saw no poll-panel after ad-overlay", AdToPoll.problem(listOf(poll(5), ad(10))))
    }
}
