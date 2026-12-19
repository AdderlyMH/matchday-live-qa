package org.matchday.live.ui

import org.junit.Test
import org.matchday.live.core.FeedItem
import org.matchday.live.core.FeedKind
import org.matchday.live.core.MatchView
import org.matchday.live.core.PLAYER_AD
import org.matchday.live.core.PLAYER_PLAYING
import org.matchday.live.core.PollOptionView
import org.matchday.live.core.PollPanelPhase
import org.matchday.live.core.PollView
import org.matchday.live.core.UiState
import org.matchday.live.ui.overlay.v2.OverlayCopy
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/*
 * R-07 (docs/adr/0015, phase 7B): overlay v2's screen model. Its texts come
 * from its own table and its poll card from its own builder, and for every
 * state the screen model equals v1's except the overlay version itself.
 */

private val TEAMS = MatchView("Lumen Bay Lanterns", "Ironvale Foxes", "LBL", "IVF", 2, 1, "61:04", "Second half")

private fun pollOf(
    phase: PollPanelPhase,
    chosen: String?,
    status: String,
) = PollView(
    id = "poll-1",
    question = "Who will score next?",
    phase = phase,
    options =
        listOf(
            PollOptionView("option-a", "Lumen Bay Lanterns", 3, 60, chosen == "option-a"),
            PollOptionView("option-b", "Ironvale Foxes", 2, 40, chosen == "option-b"),
            PollOptionView("option-c", "No more goals", 0, 0, chosen == "option-c"),
        ),
    total = 5,
    countdown = if (phase == PollPanelPhase.OPEN) "0:17" else "Closed",
    voteStatus = status,
    selectable = phase == PollPanelPhase.OPEN,
)

/** Screens as v1's core gives them: never the ad and a poll together (R-01). */
private fun screens(): List<UiState> {
    val polls =
        listOf(null) +
            PollPanelPhase.entries.flatMap { phase ->
                listOf(null, "option-a", "option-c").flatMap { chosen ->
                    listOf("", "Vote sent", "Voted", "Already voted: Ironvale Foxes").map { pollOf(phase, chosen, it) }
                }
            }
    val feeds = listOf(emptyList(), listOf(FeedItem("evt-0001", 1, 0, FeedKind.GOAL, "Goal! Lumen Bay Lanterns 1-0")))
    val out = mutableListOf<UiState>()
    for (down in listOf(false, true)) {
        for (match in listOf(null, TEAMS)) {
            for (feed in feeds) {
                for (focus in listOf("feed-list", "poll-option--option-b", "poll-dismiss")) {
                    for (announcement in listOf("", "Poll open: Who will score next?")) {
                        out += UiState(down, match, PLAYER_AD, true, null, feed, focus, announcement)
                        polls.forEach { out += UiState(down, match, PLAYER_PLAYING, false, it, feed, focus, announcement) }
                    }
                }
            }
        }
    }
    return out
}

class OverlayV2ModelTest {
    @Test
    fun `R-07 v1 and v2 give the same screen model for every screen`() {
        val all = screens()
        assertTrue(all.size > 1000, "${all.size} screens")
        for (ui in all) {
            val v1 = ScreenModel.from(ui.copy(overlayVersion = 1))
            val v2 = ScreenModel.from(ui.copy(overlayVersion = 2))
            assertEquals(1, v1.overlayVersion)
            assertEquals(2, v2.overlayVersion)
            assertEquals(v1, v2.copy(overlayVersion = 1), "v1 and v2 differ for $ui")
        }
    }

    @Test
    fun `R-07 v2's texts are the shared ones - the ad cover, the banner, results and the vote marker`() {
        assertEquals(ScreenModel.AD_BREAK, OverlayCopy.AD_COVER)
        assertEquals(ScreenModel.RECONNECTING, OverlayCopy.RECONNECTING)
        assertEquals(ScreenModel.RESULTS, OverlayCopy.RESULTS)
        assertEquals(ScreenModel.DISMISS, OverlayCopy.CLOSE_RESULTS)
        assertEquals(ScreenModel.YOUR_VOTE, OverlayCopy.YOUR_VOTE)
        val ad = ScreenModel.from(UiState(connectionDown = false, playerState = PLAYER_AD, adVisible = true, overlayVersion = 2))
        assertEquals("Ad break. The match is back soon.", ad.adOverlay)
        assertEquals("ad", ad.playerState)
    }
}
