package org.matchday.live.core

import org.junit.Test
import kotlin.test.assertEquals

private val OPTIONS = listOf("poll-option--option-a", "poll-option--option-b", "poll-option--option-c")

private val feedOnly = FocusPlan.Layout(listOf(FocusPlan.Group("feed", listOf("feed-list"))))
private val pollOpen =
    FocusPlan.Layout(
        listOf(
            FocusPlan.Group("poll", OPTIONS, claimsFocus = true),
            FocusPlan.Group("feed", listOf("feed-list")),
        ),
    )
private val pollResults =
    FocusPlan.Layout(
        listOf(
            FocusPlan.Group("poll", listOf("poll-dismiss"), claimsFocus = true),
            FocusPlan.Group("feed", listOf("feed-list")),
        ),
    )
private val noPoll =
    FocusPlan.Layout(
        listOf(
            FocusPlan.Group("poll", emptyList(), claimsFocus = true),
            FocusPlan.Group("feed", listOf("feed-list")),
        ),
    )

private fun pollView(phase: PollPanelPhase) =
    PollView(
        id = "poll-1",
        question = "Q",
        phase = phase,
        options = listOf("option-a", "option-b", "option-c").map { PollOptionView(it, it, 0, 0, false) },
        total = 0,
        countdown = "0:30",
        voteStatus = "",
        selectable = phase == PollPanelPhase.OPEN,
    )

class FocusPlanTest {
    @Test
    fun `R-01 R-11 when the poll panel appears focus moves to the first option`() {
        assertEquals(OPTIONS[0], FocusPlan.next(feedOnly, pollOpen, "feed-list"))
        assertEquals(OPTIONS[0], FocusPlan.next(noPoll, pollOpen, "feed-list"))
    }

    @Test
    fun `R-11 an unchanged layout keeps focus where it is`() {
        assertEquals(OPTIONS[2], FocusPlan.next(pollOpen, pollOpen, OPTIONS[2]))
        assertEquals("feed-list", FocusPlan.next(pollOpen, pollOpen, "feed-list"))
    }

    @Test
    fun `R-11 after the poll closes focus moves to poll-dismiss`() {
        assertEquals("poll-dismiss", FocusPlan.next(pollOpen, pollResults, OPTIONS[1]))
        assertEquals("poll-dismiss", FocusPlan.next(pollOpen, pollResults, "feed-list"))
    }

    @Test
    fun `R-11 after dismiss focus moves to feed-list`() {
        assertEquals("feed-list", FocusPlan.next(pollResults, noPoll, "poll-dismiss"))
    }

    @Test
    fun `R-06 R-11 when the panel disappears (kill switch, ad break) focus falls back to feed-list`() {
        assertEquals("feed-list", FocusPlan.next(pollOpen, feedOnly, OPTIONS[1]))
        assertEquals("feed-list", FocusPlan.next(pollOpen, noPoll, OPTIONS[1]))
        assertEquals("feed-list", FocusPlan.next(pollResults, feedOnly, "poll-dismiss"))
    }

    @Test
    fun `R-11 when the focused item disappears but its group stays, focus goes to the nearest item`() {
        val fewer =
            FocusPlan.Layout(
                listOf(
                    FocusPlan.Group("poll", OPTIONS.take(2), claimsFocus = true),
                    FocusPlan.Group("feed", listOf("feed-list")),
                ),
            )
        assertEquals(OPTIONS[1], FocusPlan.next(pollOpen, fewer, OPTIONS[2]))
    }

    @Test
    fun `R-11 focus is never lost - with no feed-list it takes the first focusable, else the fallback id`() {
        val other = FocusPlan.Layout(listOf(FocusPlan.Group("menu", listOf("menu-a"))))
        assertEquals("menu-a", FocusPlan.next(feedOnly, other, "feed-list"))
        assertEquals(FocusPlan.FALLBACK, FocusPlan.next(feedOnly, FocusPlan.Layout.EMPTY, "feed-list"))
        assertEquals(FocusPlan.FALLBACK, FocusPlan.next(FocusPlan.Layout.EMPTY, FocusPlan.Layout.EMPTY, "gone"))
    }

    @Test
    fun `a claiming group that keeps the same items does not steal focus back`() {
        assertEquals("feed-list", FocusPlan.next(pollOpen, pollOpen, "feed-list"))
    }

    @Test
    fun `R-01 a panel that comes back after an ad break claims focus again`() {
        val hidden = FocusPlan.next(pollOpen, noPoll, OPTIONS[1])
        assertEquals(OPTIONS[0], FocusPlan.next(noPoll, pollOpen, hidden))
    }

    @Test
    fun `R-11 the layout of a screen - options while open, poll-dismiss for results, feed-list always`() {
        assertEquals(pollOpen, FocusPlan.layoutOf(UiState(poll = pollView(PollPanelPhase.OPEN))))
        assertEquals(pollResults, FocusPlan.layoutOf(UiState(poll = pollView(PollPanelPhase.RESULTS))))
        assertEquals(noPoll, FocusPlan.layoutOf(UiState()))
    }
}
