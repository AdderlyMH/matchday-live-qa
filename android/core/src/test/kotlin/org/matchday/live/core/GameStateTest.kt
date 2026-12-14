package org.matchday.live.core

import org.junit.Test
import org.matchday.live.core.support.AD_BREAK_END
import org.matchday.live.core.support.POLL_1
import org.matchday.live.core.support.POLL_CLOSE
import org.matchday.live.core.support.POLL_OPEN
import org.matchday.live.core.support.event
import org.matchday.live.core.support.flagOff
import org.matchday.live.core.support.goal
import org.matchday.live.core.support.payloadOf
import org.matchday.live.core.support.pollJson
import org.matchday.live.core.support.snapshot
import org.matchday.live.core.support.snapshotJson
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertSame

private fun fromSnapshot(s: Snapshot = snapshot()): GameState = reduceGame(GameState.INITIAL, GameAction.ApplySnapshot(s, false))

private fun apply(
    state: GameState,
    vararg events: LiveEvent,
): GameState = reduceGame(state, GameAction.ApplyEvents(events.toList()))

private fun withConfigs(state: GameState = GameState.INITIAL): GameState = reduceGame(state, GameAction.ApplyPollConfigs(listOf(POLL_1)))

private val POLL_1_CONFIG = PollConfig(POLL_1.id, POLL_1.question, POLL_1.options, POLL_1.durationMs)

class GameStateTest {
    // ------------------------------------------------------------ snapshot

    @Test
    fun `R-02 a snapshot sets match, ad break, poll, flags, run and the applied seq`() {
        val state =
            fromSnapshot(
                snapshot(
                    snapshotJson(
                        run = 3,
                        lastSeq = 7,
                        virtualMs = 12000,
                        adActive = false,
                        poll = pollJson(state = "open", openedAtMs = 10000, closesAtMs = 40000),
                    ),
                ),
            )
        assertEquals(3, state.run)
        assertEquals(7, state.appliedSeq)
        assertEquals(12000, state.serverTimeMs)
        assertEquals(false, state.adBreakActive)
        assertEquals("poll-1", state.currentPollId)
        assertEquals(mapOf("poll-1" to PollRuntime(PollPhase.OPEN, 10000, 40000)), state.polls)
        assertEquals(mapOf("polls.enabled" to true), state.flags)
        assertEquals(emptyList(), state.feed)
        assertEquals(Score(1, 0), state.match?.score)
        assertEquals("half_time", state.match?.period)
        // The snapshot's poll gives a config too (duration from its open and close times).
        assertEquals(POLL_1_CONFIG, state.pollConfigs["poll-1"])
    }

    @Test
    fun `a closed poll in the snapshot is closed, and no poll means no current poll`() {
        val closed = fromSnapshot(snapshot(snapshotJson(poll = pollJson(question = "Q", state = "closed", openedAtMs = 0, closesAtMs = 9000))))
        assertEquals(PollRuntime(PollPhase.CLOSED, 0, 9000), closed.polls["poll-1"])
        assertNull(closed.pollConfigs["poll-1"]?.durationMs)
        assertNull(fromSnapshot().currentPollId)
        val notOpen = fromSnapshot(snapshot(snapshotJson(poll = pollJson(state = "none"))))
        assertEquals(PollPhase.NOT_OPEN, notOpen.polls["poll-1"]?.phase)
        val openNoTimes = fromSnapshot(snapshot(snapshotJson(poll = pollJson(state = "open", openedAtMs = 5))))
        assertNull(openNoTimes.pollConfigs["poll-1"]?.durationMs)
        val noQuestion = fromSnapshot(snapshot(snapshotJson(poll = pollJson(question = null, state = "open"))))
        assertNull(noQuestion.pollConfigs["poll-1"])
    }

    @Test
    fun `R-02 a snapshot replaces state but keeps poll configs fetched for this connection`() {
        val state = reduceGame(withConfigs(), GameAction.ApplySnapshot(snapshot(), false))
        assertEquals(POLL_1_CONFIG, state.pollConfigs["poll-1"])
    }

    @Test
    fun `R-02 a plain snapshot of the same run keeps the feed and a reset drops everything`() {
        var state = apply(fromSnapshot(), AD_BREAK_END)
        assertEquals(1, state.feed.size)
        state = reduceGame(state, GameAction.ApplySnapshot(snapshot(snapshotJson(lastSeq = 1)), false))
        assertEquals(1, state.feed.size)
        state = reduceGame(state, GameAction.ApplySnapshot(snapshot(), true))
        assertEquals(emptyList(), state.feed)
        assertEquals(0, state.appliedSeq)
    }

    @Test
    fun `R-02 a snapshot from another run drops the feed and per-poll state`() {
        var state = apply(withConfigs(fromSnapshot()), AD_BREAK_END, POLL_OPEN)
        state = reduceGame(state, GameAction.ApplySnapshot(snapshot(snapshotJson(run = 2)), false))
        assertEquals(emptyList(), state.feed)
        assertEquals(emptyMap(), state.polls)
        assertNull(state.currentPollId)
        assertEquals(2, state.run)
    }

    // ------------------------------------------------------------ events

    @Test
    fun `R-01 ad_break_end then poll_open in one batch - no ad, poll open, feed newest first`() {
        val state = apply(withConfigs(fromSnapshot()), AD_BREAK_END, POLL_OPEN)
        assertEquals(false, state.adBreakActive)
        assertEquals("poll-1", state.currentPollId)
        assertEquals(PollRuntime(PollPhase.OPEN, 0, 30000), state.polls["poll-1"])
        assertEquals(2, state.appliedSeq)
        assertEquals(
            listOf(
                Triple("evt-0002", FeedKind.POLL_OPEN, "Poll open: Who will score next?"),
                Triple("evt-0001", FeedKind.AD_BREAK_END, "Back to the match"),
            ),
            state.feed.map { Triple(it.id, it.kind, it.text) },
        )
    }

    @Test
    fun `R-04 an event at or below the applied seq is ignored (no double goal)`() {
        val g = goal(1, "home")
        val once = apply(fromSnapshot(), g)
        val twice = apply(once, g)
        assertSame(once, twice)
        assertEquals(Score(2, 0), twice.match?.score)
    }

    @Test
    fun `R-04 the same event id with a new seq is shown once in the feed`() {
        val once = apply(fromSnapshot(), AD_BREAK_END)
        val again = apply(once, event(2, "ad_break_end").copy(id = AD_BREAK_END.id))
        assertEquals(listOf(AD_BREAK_END.id), again.feed.map { it.id })
    }

    @Test
    fun `goal - score, feed text with scorer and score line`() {
        val state = apply(fromSnapshot(), goal(1, "away", "K. Ostrander"), goal(2, "home"))
        assertEquals(Score(2, 1), state.match?.score)
        assertEquals(listOf("Goal: Lumen Bay Lanterns. 2–1", "Goal: Ironvale Foxes (K. Ostrander). 1–1"), state.feed.map { it.text })
    }

    @Test
    fun `match_start, half_time, match_resume and match_end move the period and the match clock`() {
        var state = fromSnapshot(snapshot(snapshotJson(period = "pre_match", matchClockMs = 0)))
        state = apply(state, event(1, "match_start", at = 1000))
        assertEquals("first_half", state.match?.period)
        assertEquals(60_000, matchClockMs(state, 61_000))
        state = apply(state, event(2, "half_time", at = 2_701_000))
        assertEquals("half_time", state.match?.period)
        assertEquals(2_700_000, matchClockMs(state, 3_000_000))
        state = apply(state, event(3, "match_resume", at = 3_601_000))
        assertEquals("second_half", state.match?.period)
        assertEquals(2_701_000, matchClockMs(state, 3_602_000))
        state = apply(state, event(4, "match_end", at = 6_301_000))
        assertEquals("full_time", state.match?.period)
        assertEquals(5_400_000, matchClockMs(state, 9_999_999))
        assertEquals(listOf(FeedKind.FULL_TIME, FeedKind.HALF_TIME, FeedKind.KICK_OFF), state.feed.map { it.kind })
        assertEquals(listOf("Full time", "Half time", "Kick-off"), state.feed.map { it.text })
    }

    @Test
    fun `ad_break_start and ad_break_end`() {
        var state = fromSnapshot(snapshot(snapshotJson(adActive = false)))
        state = apply(state, event(1, "ad_break_start", at = 5))
        assertEquals(true, state.adBreakActive)
        assertEquals(FeedItem("evt-0001", 1, 5, FeedKind.AD_BREAK_START, "Ad break"), state.feed[0])
        state = apply(state, event(2, "ad_break_end", at = 9))
        assertEquals(false, state.adBreakActive)
    }

    @Test
    fun `poll_close closes the poll at its time and adds a feed item`() {
        val state = apply(withConfigs(fromSnapshot()), AD_BREAK_END, POLL_OPEN, POLL_CLOSE)
        assertEquals(PollRuntime(PollPhase.CLOSED, 0, 30000), state.polls["poll-1"])
        assertEquals(FeedKind.POLL_CLOSE, state.feed[0].kind)
        assertEquals("Poll closed: Who will score next?", state.feed[0].text)
    }

    @Test
    fun `R-04 a poll_open after the poll closed does not reopen it, and a second close changes nothing`() {
        val closed = apply(withConfigs(fromSnapshot()), AD_BREAK_END, POLL_OPEN, POLL_CLOSE)
        val again = apply(closed, event(4, "poll_open", payloadOf("poll_id" to "poll-1"), 31000))
        assertEquals(PollPhase.CLOSED, again.polls["poll-1"]?.phase)
        assertEquals(4, again.appliedSeq)
        val reopenedWhileOpen = apply(withConfigs(fromSnapshot()), POLL_OPEN, event(3, "poll_open", payloadOf("poll_id" to "poll-1"), 7))
        assertEquals(PollRuntime(PollPhase.OPEN, 0, 30000), reopenedWhileOpen.polls["poll-1"])
        val closedTwice = apply(closed, event(4, "poll_close", payloadOf("poll_id" to "poll-1"), 40000))
        assertEquals(30000, closedTwice.polls["poll-1"]?.closesAtMs)
        assertEquals(closed.feed, closedTwice.feed)
    }

    @Test
    fun `R-01 poll_open before its config is known - open with no close time, filled in when configs arrive`() {
        var state = apply(fromSnapshot(), AD_BREAK_END, POLL_OPEN)
        assertEquals(PollRuntime(PollPhase.OPEN, 0, null), state.polls["poll-1"])
        assertEquals("Poll open", state.feed[0].text)
        state = withConfigs(state)
        assertEquals(30000, state.polls["poll-1"]?.closesAtMs)
    }

    @Test
    fun `configs never change a closed poll or an open poll that already has a close time`() {
        val closed = apply(fromSnapshot(), POLL_OPEN, POLL_CLOSE)
        assertEquals(PollRuntime(PollPhase.CLOSED, 0, 30000), withConfigs(closed).polls["poll-1"])
        val known = fromSnapshot(snapshot(snapshotJson(poll = pollJson(state = "open", openedAtMs = 0, closesAtMs = 5000))))
        assertEquals(5000, withConfigs(known).polls["poll-1"]?.closesAtMs)
        val noOpenTime = fromSnapshot(snapshot(snapshotJson(poll = pollJson(state = "open"))))
        assertNull(withConfigs(noOpenTime).polls["poll-1"]?.closesAtMs)
    }

    @Test
    fun `poll_close for a poll never seen open still records it closed`() {
        val state = apply(fromSnapshot(), POLL_CLOSE)
        assertEquals(PollRuntime(PollPhase.CLOSED, null, 30000), state.polls["poll-1"])
        assertEquals("Poll closed", state.feed[0].text)
    }

    @Test
    fun `R-06 flag_change sets the flag`() {
        val state = apply(fromSnapshot(), flagOff(1))
        assertEquals(false, state.flags["polls.enabled"])
        assertEquals(emptyList(), state.feed)
    }

    @Test
    fun `R-08 unknown event types and bad payloads are ignored but their seq is applied`() {
        val before = fromSnapshot()
        val state = apply(before, event(1, "var_check", payloadOf("minute" to 12)), event(2, "goal", payloadOf("team" to "x")))
        assertEquals(2, state.appliedSeq)
        assertEquals(before.match, state.match)
        assertEquals(emptyList(), state.feed)
    }

    @Test
    fun `server time only moves forward with event times`() {
        val state = apply(fromSnapshot(snapshot(snapshotJson(virtualMs = 500))), event(1, "match_start", at = 100))
        assertEquals(500, state.serverTimeMs)
        val later = apply(fromSnapshot(snapshot(snapshotJson(virtualMs = 500))), event(1, "match_start", at = 900))
        assertEquals(900, later.serverTimeMs)
    }

    @Test
    fun `events before any snapshot only advance the seq (no match to change)`() {
        val state = apply(GameState.INITIAL, goal(1, "home"), event(2, "match_end"))
        assertNull(state.match)
        assertEquals(2, state.appliedSeq)
        assertEquals(0, state.serverTimeMs)
    }

    @Test
    fun `the feed keeps the newest 50 items, keyed by event id`() {
        var state = fromSnapshot(snapshot(snapshotJson(adActive = false)))
        for (seq in 1L..60L) state = apply(state, event(seq, if (seq % 2 == 1L) "ad_break_start" else "ad_break_end", at = seq))
        assertEquals(FEED_LIMIT, state.feed.size)
        assertEquals("evt-0060", state.feed[0].id)
        assertEquals(
            50,
            state.feed
                .map { it.id }
                .toSet()
                .size,
        )
    }

    // ------------------------------------------------------------ formatting

    @Test
    fun `formatMatchClock is MM colon SS with minutes not capped at 99`() {
        mapOf(0L to "00:00", 61_999L to "01:01", 2_700_000L to "45:00", 5_999_000L to "99:59", 6_000_000L to "100:00")
            .forEach { (ms, text) -> assertEquals(text, formatMatchClock(ms), "$ms") }
    }

    @Test
    fun `R-08 periodLabel shows unknown values as they are`() {
        mapOf(
            "pre_match" to "Pre-match",
            "first_half" to "First half",
            "half_time" to "Half time",
            "second_half" to "Second half",
            "full_time" to "Full time",
            "extra_time" to "extra_time",
        ).forEach { (period, label) -> assertEquals(label, periodLabel(period)) }
    }

    @Test
    fun `matchClockMs is 0 with no match, and frozen when no server time is known`() {
        assertEquals(0, matchClockMs(GameState.INITIAL, 1000))
        val state = apply(fromSnapshot(snapshot(snapshotJson(period = "pre_match", matchClockMs = 0))), event(1, "match_start", at = 0))
        assertEquals(0, matchClockMs(state, null))
    }
}
