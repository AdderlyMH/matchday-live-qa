package org.matchday.live.testkit

import org.junit.Test
import kotlin.test.assertEquals

class FrameInvariantsTest {
    private fun node(
        tag: String?,
        focusable: Boolean = false,
        focused: Boolean = false,
    ) = FrameNode(tag, focusable, focused)

    private val feed = node("feed-list", focusable = true)

    @Test
    fun `a clean frame has no violation`() {
        val frame = listOf(node("app-root"), node("ad-overlay"), feed.copy(focused = true), node("feed-item--evt-0001"))
        assertEquals(emptyList(), FrameInvariants.check(frame, ready = true))
    }

    @Test
    fun `R-01 I1 the ad overlay and the poll panel together are a violation`() {
        val frame = listOf(node("ad-overlay"), node("poll-panel"), feed.copy(focused = true))
        assertEquals(listOf("I1 ad-overlay and poll-panel are present in the same frame"), FrameInvariants.check(frame, ready = true))
    }

    @Test
    fun `R-11 I2 focusable elements with none focused is a violation once ready, not before`() {
        val frame = listOf(node("poll-option--option-a", focusable = true), feed)
        assertEquals(
            listOf("I2 no element has focus; focusable: poll-option--option-a, feed-list"),
            FrameInvariants.check(frame, ready = true),
        )
        assertEquals(emptyList(), FrameInvariants.check(frame, ready = false))
        assertEquals(emptyList(), FrameInvariants.check(listOf(node("app-root")), ready = true))
    }

    @Test
    fun `R-04 I3 two nodes with the same feed-item tag are a violation`() {
        val frame = listOf(feed.copy(focused = true), node("feed-item--evt-0002"), node("feed-item--evt-0002"), node("feed-item--evt-0001"))
        assertEquals(listOf("I3 feed-item--evt-0002 appears 2 times"), FrameInvariants.check(frame, ready = true))
    }

    @Test
    fun `a frame with every problem reports each one`() {
        val frame = listOf(node("ad-overlay"), node("poll-panel"), feed, node("feed-item--e"), node("feed-item--e"))
        assertEquals(listOf("I1", "I2", "I3"), FrameInvariants.check(frame, ready = true).map { it.take(2) })
    }

    @Test
    fun `untagged nodes are ignored except for focus`() {
        val frame = listOf(node(null, focusable = true, focused = true), node(null), feed)
        assertEquals(emptyList(), FrameInvariants.check(frame, ready = true))
    }
}
