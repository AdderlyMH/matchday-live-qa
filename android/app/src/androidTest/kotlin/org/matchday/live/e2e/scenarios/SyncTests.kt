package org.matchday.live.e2e.scenarios

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.matchday.live.e2e.harness.Env
import org.matchday.live.e2e.harness.MatchdayRule
import org.matchday.live.e2e.harness.Scenario
import org.matchday.live.e2e.harness.assertFeedItemOnce
import org.matchday.live.e2e.harness.feedHas
import org.matchday.live.e2e.harness.feedIds
import org.matchday.live.e2e.harness.waitForFeedItem
import org.matchday.live.e2e.harness.waitForGone
import org.matchday.live.e2e.harness.waitForTag
import org.matchday.live.e2e.harness.waitForText
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** SYNC-001, SYNC-002 and SYNC-003 (full-match-demo). *
 * Test names follow test-plan/FORMAT.md (VOTE_003_…__a), which ktlint's
 * naming rule rejects: hence the @Suppress.
 */
@Suppress("ktlint:standard:function-naming")
@RunWith(AndroidJUnit4::class)
class SyncTests {
    @get:Rule
    val m = MatchdayRule()

    private fun once(id: String) = m.assertFeedItemOnce(id)

    /** How many distinct times the announcer started to read [text] (a live region announces on change). */
    private fun announcements(text: String): Int {
        val texts = m.recorder.states().map { it.announcer }
        return texts.indices.count { i -> texts[i].contains(text) && (i == 0 || texts[i - 1] != texts[i]) }
    }

    @Test
    @Scenario("SYNC-001")
    fun SYNC_001_memberWhoJoinsMidMatchSeesTheRightStateWithNothingReplayed() {
        // The app opens at t+2730000ms: evt-0001..0004 (kick-off, home goal, half time, ad break) were emitted before.
        val s = m.start(Env.FULL_MATCH, startAtMs = 2_730_000)
        assertTrue(m.exists("app-root"))
        assertFalse(m.exists("connection-banner"))
        assertEquals("1", m.text("score-home"))
        assertEquals("0", m.text("score-away"))
        assertEquals("Half time", m.text("match-period"))
        assertEquals("45:00", m.text("match-clock"))
        assertTrue(m.exists("ad-overlay"))
        assertEquals("ad", m.text("player-state"))
        (1..4).forEach { assertFalse(m.feedHas("evt-000$it"), "evt-000$it was not replayed") }
        assertEquals(0, announcements("Goal"), "the goal scored before the app opened is not announced")

        // t+2760000ms ad_break_end, poll_open (same tick)
        s.advanceTo(2_760_000)
        m.waitForGone("ad-overlay")
        m.waitForFeedItem("evt-0005")
        once("evt-0005")
        m.waitForTag("poll-panel")
        m.waitForText("poll-question", "Who had the better first half?")
        m.waitForFeedItem("evt-0006")
        once("evt-0006")

        // t+4980000ms away goal (poll_close and match_resume are emitted on the way)
        s.advanceTo(4_980_000)
        m.waitForText("score-away", "1")
        assertEquals("1", m.text("score-home"))
        m.waitForText("match-period", "Second half")
        m.waitForFeedItem("evt-0009")
        once("evt-0009")
        m.waitForText("announcer", "Goal for Ironvale Foxes, K. Ostrander. Lumen Bay Lanterns 1, Ironvale Foxes 1.")
        assertEquals(1, announcements("Goal for Ironvale Foxes"), "the goal is announced once")
        val ids = m.feedIds()
        assertEquals(ids.size, ids.toSet().size, "every feed item has a different event id: $ids")
    }

    @Test
    @Scenario("SYNC-002")
    fun SYNC_002_missedEventsAppearOnceAndInOrderAfterReconnecting() {
        val s = m.start(Env.FULL_MATCH) // the app is open before t+0ms

        // t+0ms match_start
        s.advanceTo(0)
        m.waitForText("match-period", "First half")
        m.waitForFeedItem("evt-0001")
        once("evt-0001")

        // t+1000ms disconnect: the member's network is cut (net-switch DOWN)
        s.advanceTo(1000)
        m.net.down()
        // t+1000ms inject_disconnect: live-sim drops every /live socket at once
        m.stack.injectDisconnect()
        m.waitForText("connection-banner", "Reconnecting...")
        assertEquals("0", m.text("score-home"))
        assertEquals("First half", m.text("match-period"))

        // t+754000ms home goal, while the client is offline
        s.advanceTo(754_000)
        assertEquals("0", m.text("score-home"))
        assertFalse(m.feedHas("evt-0002"))
        assertEquals("Reconnecting...", m.text("connection-banner"))

        // t+2700000ms half_time and ad_break_start, still offline
        s.advanceTo(2_700_000)
        assertEquals("First half", m.text("match-period"))
        assertFalse(m.exists("ad-overlay"))

        // reconnect: the network comes back; the client reconnects on its own backoff
        m.net.up()
        m.waitForGone("connection-banner", Env.RECONNECT_WAIT_MS) // see Env.RECONNECT_WAIT_MS
        m.waitForText("score-home", "1")
        m.waitForText("match-period", "Half time")
        assertTrue(m.exists("ad-overlay"))
        assertEquals("ad", m.text("player-state"))
        listOf("evt-0002", "evt-0003", "evt-0004").forEach {
            m.waitForFeedItem(it)
            once(it)
        }
        // Resumed with since and run: evt-0001 from before the drop is still there (a reset
        // snapshot would have dropped the feed) and the replay came in seq order, newest first.
        assertEquals(listOf("evt-0004", "evt-0003", "evt-0002", "evt-0001"), m.feedIds())
    }

    @Test
    @Scenario("SYNC-003")
    fun SYNC_003_duplicatedEventAppearsOnceAndChangesTheScoreOnce() {
        val s = m.start(Env.FULL_MATCH)

        // t+0ms match_start
        s.advanceTo(0)
        m.waitForFeedItem("evt-0001")
        once("evt-0001")

        // t+754000ms home goal
        s.advanceTo(754_000)
        m.waitForText("score-home", "1")
        assertEquals("0", m.text("score-away"))
        m.waitForFeedItem("evt-0002")
        once("evt-0002")
        m.waitForText(
            "announcer",
            "Goal for Lumen Bay Lanterns, A. Brightwater. Lumen Bay Lanterns 1, Ironvale Foxes 0.",
        )

        // t+760000ms inject_duplicate evt-0002: the same id and seq again
        s.advanceTo(760_000)
        m.stack.injectDuplicate("evt-0002")
        m.wire.waitFor(m.compose, "\"id\":\"evt-0002\"", times = 2) // the duplicate reached the app and was handled
        assertEquals("1", m.text("score-home"))
        once("evt-0002")
        assertEquals(1, announcements("Goal for Lumen Bay Lanterns"), "the goal is not announced a second time")
    }
}
