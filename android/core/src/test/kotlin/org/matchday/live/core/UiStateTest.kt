package org.matchday.live.core

import org.junit.Test
import org.matchday.live.core.support.AD_BREAK_END
import org.matchday.live.core.support.POLL_1
import org.matchday.live.core.support.POLL_CLOSE
import org.matchday.live.core.support.POLL_OPEN
import org.matchday.live.core.support.flagOff
import org.matchday.live.core.support.pollJson
import org.matchday.live.core.support.snapshot
import org.matchday.live.core.support.snapshotJson
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun game(vararg events: LiveEvent): GameState {
    var state = reduceGame(GameState.INITIAL, GameAction.ApplyPollConfigs(listOf(POLL_1)))
    state = reduceGame(state, GameAction.ApplySnapshot(snapshot(), false))
    return reduceGame(state, GameAction.ApplyEvents(events.toList()))
}

private fun input(
    game: GameState = game(AD_BREAK_END, POLL_OPEN),
    tallies: TallyState = emptyMap(),
    votes: Map<String, VoteStatus> = emptyMap(),
    dismissed: Set<String> = emptySet(),
    liveStatus: ConnectionStatus = ConnectionStatus.CONNECTED,
    voteStatus: ConnectionStatus = ConnectionStatus.CONNECTED,
    serverNowMs: Long? = 2000,
) = ViewInput(game, tallies, votes, dismissed, liveStatus, voteStatus, serverNowMs)

class UiStateTest {
    // ------------------------------------------------------------ poll panel visibility (R-01, R-06)

    @Test
    fun `visible when the poll is open, no ad break, flag on and the config known`() {
        assertTrue(isPollPanelVisible(game(AD_BREAK_END, POLL_OPEN), emptySet()))
    }

    @Test
    fun `R-01 never visible during an ad break, even with the poll open`() {
        val duringAd = game(POLL_OPEN) // ad break still active
        assertEquals(PollPhase.OPEN, duringAd.polls["poll-1"]?.phase)
        assertFalse(isPollPanelVisible(duringAd, emptySet()))
    }

    @Test
    fun `R-06 the kill switch hides it, while a flag that is not off keeps it`() {
        assertFalse(isPollPanelVisible(game(AD_BREAK_END, POLL_OPEN, flagOff(3)), emptySet()))
        val noFlags = game(AD_BREAK_END, POLL_OPEN).copy(flags = emptyMap())
        assertTrue(isPollPanelVisible(noFlags, emptySet()))
    }

    @Test
    fun `R-01 hidden while the poll configuration is unknown`() {
        var state = reduceGame(GameState.INITIAL, GameAction.ApplySnapshot(snapshot(), false))
        state = reduceGame(state, GameAction.ApplyEvents(listOf(AD_BREAK_END, POLL_OPEN)))
        assertFalse(isPollPanelVisible(state, emptySet()))
    }

    @Test
    fun `a closed poll shows results until dismissed`() {
        val closed = game(AD_BREAK_END, POLL_OPEN, POLL_CLOSE)
        assertTrue(isPollPanelVisible(closed, emptySet()))
        assertFalse(isPollPanelVisible(closed, setOf("poll-1")))
    }

    @Test
    fun `no poll, a poll without runtime, or a poll not open yet shows nothing`() {
        assertFalse(isPollPanelVisible(game(AD_BREAK_END), emptySet()))
        assertFalse(isPollPanelVisible(game(AD_BREAK_END).copy(currentPollId = "poll-1"), emptySet()))
        val notOpen =
            reduceGame(
                game(AD_BREAK_END),
                GameAction.ApplySnapshot(snapshot(snapshotJson(adActive = false, poll = pollJson(question = "Q", state = "none"))), false),
            )
        assertFalse(isPollPanelVisible(notOpen, emptySet()))
    }

    // ------------------------------------------------------------ buildUiState

    @Test
    fun `score bar, clock, period, player state, feed`() {
        val ui = buildUiState(input(game = game(AD_BREAK_END)))
        assertEquals(MatchView("Lumen Bay Lanterns", "Ironvale Foxes", "LBL", "IVF", 1, 0, "45:00", "Half time"), ui.match)
        assertEquals(PLAYER_PLAYING, ui.playerState)
        assertFalse(ui.adVisible)
        assertEquals(listOf("evt-0001"), ui.feed.map { it.id })
        assertNull(ui.poll)
    }

    @Test
    fun `R-01 during an ad break - player ad, ad overlay on, no poll`() {
        val ui = buildUiState(input(game = game(POLL_OPEN)))
        assertEquals(PLAYER_AD, ui.playerState)
        assertTrue(ui.adVisible)
        assertNull(ui.poll)
    }

    @Test
    fun `no match yet (before the first snapshot)`() {
        assertNull(buildUiState(input(game = GameState.INITIAL)).match)
    }

    @Test
    fun `R-05 an open poll - countdown by the server clock, live counts and percentages`() {
        val ui =
            buildUiState(
                input(
                    serverNowMs = 2000,
                    tallies = mapOf("poll-1" to PollTally("poll-1", "open", mapOf("option-a" to 1, "option-b" to 3), 4, 4)),
                ),
            )
        val poll = ui.poll!!
        assertEquals("poll-1", poll.id)
        assertEquals("Who will score next?", poll.question)
        assertEquals(PollPanelPhase.OPEN, poll.phase)
        assertEquals("0:28", poll.countdown)
        assertEquals(4, poll.total)
        assertTrue(poll.selectable)
        assertEquals("", poll.voteStatus)
        assertEquals(
            listOf(
                PollOptionView("option-a", "Lumen Bay Lanterns", 1, 25, false),
                PollOptionView("option-b", "Ironvale Foxes", 3, 75, false),
                PollOptionView("option-c", "No more goals", 0, 0, false),
            ),
            poll.options,
        )
    }

    @Test
    fun `vote status text and the chosen option`() {
        val sending = buildUiState(input(votes = mapOf("poll-1" to VoteStatus.Sending("option-b", 1))))
        assertEquals("Vote sent", sending.poll?.voteStatus)
        assertEquals(
            "option-b",
            sending.poll
                ?.options
                ?.single { it.chosen }
                ?.id,
        )
        val voted = buildUiState(input(votes = mapOf("poll-1" to VoteStatus.Voted("option-c"))))
        assertEquals(
            "option-c",
            voted.poll
                ?.options
                ?.single { it.chosen }
                ?.id,
        )
        val already = buildUiState(input(votes = mapOf("poll-1" to VoteStatus.AlreadyVoted("option-a"))))
        assertEquals("Already voted: Lumen Bay Lanterns", already.poll?.voteStatus)
        val closedOut = buildUiState(input(votes = mapOf("poll-1" to VoteStatus.PollClosed("option-a"))))
        assertTrue(closedOut.poll!!.options.none { it.chosen })
        val unknownLabel = buildUiState(input(votes = mapOf("poll-1" to VoteStatus.AlreadyVoted("option-z"))))
        assertEquals("Already voted: option-z", unknownLabel.poll?.voteStatus)
    }

    @Test
    fun `results after close - phase results, not selectable, countdown Closed`() {
        val poll = buildUiState(input(game = game(AD_BREAK_END, POLL_OPEN, POLL_CLOSE))).poll!!
        assertEquals(PollPanelPhase.RESULTS, poll.phase)
        assertFalse(poll.selectable)
        assertEquals("Closed", poll.countdown)
    }

    @Test
    fun `connection banner when either socket is down`() {
        assertFalse(buildUiState(input()).connectionDown)
        assertTrue(buildUiState(input(liveStatus = ConnectionStatus.RECONNECTING)).connectionDown)
        assertTrue(buildUiState(input(voteStatus = ConnectionStatus.CONNECTING)).connectionDown)
    }

    @Test
    fun `the default UiState is the screen before any connection - banner on, focus on feed-list`() {
        val ui = UiState()
        assertTrue(ui.connectionDown)
        assertEquals(ElementIds.FEED_LIST, ui.focus)
    }
}
