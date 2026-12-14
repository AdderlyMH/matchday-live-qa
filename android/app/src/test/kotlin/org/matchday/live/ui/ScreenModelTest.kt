package org.matchday.live.ui

import org.junit.Test
import org.matchday.live.core.FeedItem
import org.matchday.live.core.FeedKind
import org.matchday.live.core.MatchView
import org.matchday.live.core.PLAYER_AD
import org.matchday.live.core.PollOptionView
import org.matchday.live.core.PollPanelPhase
import org.matchday.live.core.PollView
import org.matchday.live.core.UiState
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val MATCH = MatchView("Lumen Bay Lanterns", "Ironvale Foxes", "LBL", "IVF", 1, 0, "45:00", "Half time")

private fun poll(
    phase: PollPanelPhase,
    chosen: String? = null,
) = PollView(
    id = "poll-1",
    question = "Who will score next?",
    phase = phase,
    options =
        listOf(
            PollOptionView("option-a", "Lumen Bay Lanterns", 1, 25, chosen == "option-a"),
            PollOptionView("option-b", "Ironvale Foxes", 3, 75, chosen == "option-b"),
        ),
    total = 4,
    countdown = if (phase == PollPanelPhase.OPEN) "0:28" else "Closed",
    voteStatus = if (chosen == null) "" else "Voted",
    selectable = phase == PollPanelPhase.OPEN,
)

class ScreenModelTest {
    @Test
    fun `R-02 before the first snapshot the banner shows and the score bar has placeholders`() {
        val model = ScreenModel.from(UiState())
        assertEquals("Reconnecting...", model.banner)
        assertEquals("0", model.homeScore)
        assertEquals("00:00", model.clock)
        assertNull(model.poll)
        assertEquals("feed-list", model.focus)
        assertEquals("Match events appear here.", model.feedEmptyText)
    }

    @Test
    fun `score bar texts - scores are digits only, clock and period as the state says`() {
        val model = ScreenModel.from(UiState(connectionDown = false, match = MATCH))
        assertNull(model.banner)
        assertEquals(listOf("Lumen Bay Lanterns", "Ironvale Foxes", "1", "0", "45:00", "Half time"), listOf(model.homeName, model.awayName, model.homeScore, model.awayScore, model.clock, model.period))
        assertTrue(model.homeScore.all { it.isDigit() })
    }

    @Test
    fun `R-01 the ad overlay text exists only during an ad break, with player-state ad`() {
        val ad = ScreenModel.from(UiState(playerState = PLAYER_AD, adVisible = true))
        assertEquals("ad", ad.playerState)
        assertEquals("Ad break. The match is back soon.", ad.adOverlay)
        assertNull(ScreenModel.from(UiState()).adOverlay)
    }

    @Test
    fun `R-11 an open poll - option buttons named by their visible label, digit counts, countdown, no results`() {
        val panel = ScreenModel.from(UiState(poll = poll(PollPanelPhase.OPEN))).poll!!
        assertEquals("Who will score next?", panel.question)
        assertEquals("0:28", panel.countdown)
        assertNull(panel.resultsLabel)
        assertNull(panel.dismissText)
        assertEquals(listOf("poll-option--option-a", "poll-option--option-b"), panel.rows.map { it.tag })
        assertEquals(listOf("poll-count--option-a", "poll-count--option-b"), panel.rows.map { it.countTag })
        assertEquals(listOf("1", "3"), panel.rows.map { it.countText })
        assertEquals(listOf("25%", "75%"), panel.rows.map { it.percentText })
        assertTrue(panel.rows.all { it.selectable })
        // The accessible name is the visible text, so it always contains the label (WCAG 2.5.3).
        panel.rows.forEach { assertTrue(it.buttonText.contains(it.label)) }
    }

    @Test
    fun `R-03 the chosen option says so in its visible text, which is also its name`() {
        val rows = ScreenModel.from(UiState(poll = poll(PollPanelPhase.OPEN, chosen = "option-b"))).poll!!.rows
        assertEquals("Ironvale Foxes. Your vote", rows[1].buttonText)
        assertEquals("Lumen Bay Lanterns", rows[0].buttonText)
        assertTrue(rows[1].chosen)
    }

    @Test
    fun `R-11 results - Results label, dismiss button, no countdown, rows not selectable`() {
        val panel = ScreenModel.from(UiState(poll = poll(PollPanelPhase.RESULTS, chosen = "option-a"))).poll!!
        assertEquals("Results", panel.resultsLabel)
        assertEquals("Close results", panel.dismissText)
        assertNull(panel.countdown)
        assertEquals("Voted", panel.voteStatus)
        assertTrue(panel.rows.none { it.selectable })
    }

    @Test
    fun `feed rows are keyed by event id, newest first as given, and the announcement and focus pass through`() {
        val feed =
            listOf(
                FeedItem("evt-0002", 2, 0, FeedKind.POLL_OPEN, "Poll open: Who will score next?"),
                FeedItem("evt-0001", 1, 0, FeedKind.AD_BREAK_END, "Back to the match"),
            )
        val model = ScreenModel.from(UiState(feed = feed, announcement = "Poll open: Q", focus = "poll-option--option-a"))
        assertEquals(listOf(FeedRow("feed-item--evt-0002", "Poll open: Who will score next?"), FeedRow("feed-item--evt-0001", "Back to the match")), model.feed)
        assertEquals("Poll open: Q", model.announcement)
        assertEquals("poll-option--option-a", model.focus)
    }
}
