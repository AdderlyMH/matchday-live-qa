package org.matchday.live.e2e

import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.test.junit4.accessibility.enableAccessibilityChecks
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.tryPerformAccessibilityChecks
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.matchday.live.e2e.harness.Env
import org.matchday.live.e2e.harness.MatchdayRule
import org.matchday.live.e2e.harness.ScreenOverrideRule
import org.matchday.live.e2e.harness.Ui
import org.matchday.live.e2e.harness.feedIds
import org.matchday.live.e2e.harness.waitForFeedItem
import org.matchday.live.e2e.harness.waitForTag
import org.matchday.live.e2e.harness.waitForText
import kotlin.test.assertTrue

/**
 * R-11 on a small phone: the CI emulator's 320x640 screen at 160 dpi (or the
 * screen given with `-e screen WxH@dpi`). With a poll open or its results
 * showing, the member must still see the feed (at least one full row, the
 * newest fully visible), reach every poll control, and the Accessibility Test
 * Framework must find nothing. Titled with the risk id: no shared scenario
 * owns screen sizes.
 */
@RunWith(AndroidJUnit4::class)
class R11SmallScreenLayoutTest {
    @get:Rule(order = 0)
    val screen = ScreenOverrideRule()

    @get:Rule(order = 1)
    val m = MatchdayRule()

    private fun bounds(tag: String): Rect = Ui.node(m.compose, tag).fetchSemanticsNode().boundsInRoot

    private fun Rect.contains(inner: Rect): Boolean =
        inner.left >= left - 0.5f && inner.top >= top - 0.5f && inner.right <= right + 0.5f &&
            inner.bottom <= bottom + 0.5f

    /** (a) The feed is at least one full row high and its newest row is fully visible on screen. */
    private fun assertFeedShowsNewestRow() {
        val newest = m.feedIds().first()
        val list = bounds("feed-list")
        val row = bounds("feed-item--$newest")
        val root = bounds("app-root")
        assertTrue(
            row.height > 0f,
            "the newest row $newest has no visible height: feed-list is ${list.height} px high ($list)",
        )
        assertTrue(
            list.height >= row.height,
            "feed-list is ${list.height} px high, less than one row (${row.height} px)",
        )
        assertTrue(list.contains(row), "the newest row $newest $row is not fully inside feed-list $list")
        assertTrue(root.contains(row), "the newest row $newest $row is not fully on screen $root")
    }

    /** (b) Every control of the poll panel can be brought fully into view inside the panel and the screen. */
    private fun assertReachable(tags: List<String>) {
        for (tag in tags) {
            val node = Ui.node(m.compose, tag)
            val panel = bounds("poll-panel")
            if (!panel.contains(bounds(tag))) node.performScrollTo()
            val visiblePanel = bounds("poll-panel").intersect(bounds("app-root"))
            assertTrue(
                visiblePanel.contains(bounds(tag)),
                "$tag ${bounds(tag)} cannot be brought fully into view (panel on screen: $visiblePanel)",
            )
        }
    }

    /**
     * (c) The Accessibility Test Framework checks, enabled only here so that the
     * scrolls above report the layout assertions (a) and (b) first, not an ATF finding.
     */
    private fun accessibilityChecks() {
        m.compose.enableAccessibilityChecks()
        m.compose.waitForIdle()
        m.compose.onRoot().tryPerformAccessibilityChecks()
    }

    private val options = listOf("a", "b", "c").map { "poll-option--option-$it" }

    @Test
    fun pollOpenOnASmallScreenKeepsTheFeedVisibleAndEveryOptionReachable() {
        val s = m.start(Env.VOTE_003)
        s.advanceTo(0) // ad_break_end and poll_open
        m.waitForTag("poll-panel")
        m.waitForFeedItem("evt-0002")
        assertFeedShowsNewestRow()
        assertReachable(options)
        accessibilityChecks()
    }

    @Test
    fun resultsOnASmallScreenKeepTheFeedVisibleAndDismissReachable() {
        val s = m.start(Env.VOTE_003)
        s.advanceTo(0)
        m.waitForTag("poll-panel")
        s.advanceTo(30000) // poll_close
        m.waitForText("poll-results-label", "Results")
        m.waitForFeedItem("evt-0003")
        assertFeedShowsNewestRow()
        assertReachable(options + "poll-dismiss")
        accessibilityChecks()
    }
}
