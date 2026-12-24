package org.matchday.live.e2e.scenarios

import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.matchday.live.e2e.harness.Env
import org.matchday.live.e2e.harness.MatchdayRule
import org.matchday.live.e2e.harness.Overlay
import org.matchday.live.e2e.harness.Scenario
import org.matchday.live.e2e.harness.Traced
import org.matchday.live.e2e.harness.Ui
import org.matchday.live.e2e.harness.waitForFeedItem
import org.matchday.live.e2e.harness.waitForGone
import org.matchday.live.e2e.harness.waitForTag
import org.matchday.live.e2e.harness.waitForText
import org.matchday.live.testkit.FailMode
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** VOTE-001, VOTE-002, VOTE-004 and VOTE-005 (VOTE-003 has its own class: two arrival orders). *
 * Test names follow test-plan/FORMAT.md (VOTE_003_…__a), which ktlint's
 * naming rule rejects: hence the @Suppress.
 */
@Suppress("ktlint:standard:function-naming")
@RunWith(AndroidJUnit4::class)
class VoteTests {
    @get:Rule
    val m = MatchdayRule()

    private fun tap(tag: String) = Ui.node(m.compose, tag).performClick()

    private fun votesFrom(member: String) = m.stack.votes().filter { it.memberId == member }

    @Test
    @Scenario("VOTE-001")
    fun VOTE_001_memberVotesOnceAndTheVoteIsCountedOnce() {
        val s = m.start(Env.VOTE_003)

        // t+0ms ad_break_end
        s.advanceTo(0) // also emits poll_open (same tick); vote-service applied seq 2 (wait-for-seq)
        m.waitForGone("ad-overlay")

        // t+0ms poll_open
        m.waitForTag("poll-panel")
        m.waitForText("poll-count--option-b", "0")
        assertEquals("", m.text("poll-vote-status"))

        // t+2000ms vote option-b (mobile: tap it). The request is held for a moment so the
        // in-flight state is observable as a condition, then let through.
        s.advanceTo(2000)
        m.votes.hold()
        tap("poll-option--option-b")
        m.compose.waitUntil(Env.WAIT_MS) { m.votes.held() == 1 }
        m.waitForText("poll-vote-status", "Vote sent")
        m.votes.release()
        m.waitForText("poll-vote-status", "Voted")
        m.waitForText("poll-count--option-b", "1")
        val counted = votesFrom("member-a")
        assertEquals(1, counted.size, "exactly one vote from member-a: $counted")
        assertEquals("poll-1" to "option-b", counted.single().pollId to counted.single().optionId)

        // t+2500ms the member tries option-c
        s.advanceTo(2500)
        tap("poll-option--option-c")
        m.compose.waitForIdle()
        assertEquals("Voted", m.text("poll-vote-status"))
        assertEquals("0", m.text("poll-count--option-c"))
        assertEquals("1", m.text("poll-count--option-b"))
        assertEquals(1, votesFrom("member-a").size, "no second vote was counted")
        assertEquals(1, m.votes.attempts().size, "no second vote request was sent: ${m.votes.attempts()}")
    }

    @Test
    @Scenario("VOTE-002")
    fun VOTE_002_lostAnswerIsRetriedWithTheSameKeyAndCountedOnce() {
        val s = m.start(Env.VOTE_003)

        // t+0ms ad_break_end, poll_open
        s.advanceTo(0)
        m.waitForGone("ad-overlay")
        m.waitForTag("poll-panel")

        // t+1000ms fail_next: the next vote is committed, then its connection is dropped
        s.advanceTo(1000)
        m.stack.failNext(1, FailMode.DROP_RESPONSE_AFTER_COMMIT)
        assertEquals("", m.text("poll-vote-status"))

        // t+2000ms vote option-b
        s.advanceTo(2000)
        m.votes.hold()
        tap("poll-option--option-b")
        m.compose.waitUntil(Env.WAIT_MS) { m.votes.held() == 1 }
        m.waitForText("poll-vote-status", "Vote sent") // the first attempt has no answer yet
        m.votes.release()
        m.waitForText("poll-vote-status", "Voted")
        val attempts = m.votes.attempts()
        assertTrue(attempts.size >= 2, "the lost answer was retried: $attempts")
        assertNull(attempts.first().status, "the first attempt got no answer (dropped after commit)")
        assertEquals(
            1,
            attempts
                .mapNotNull {
                    it.idempotencyKey
                }.toSet()
                .size,
            "every attempt carries the same Idempotency-Key: $attempts",
        )
        assertEquals(200, attempts.last().status)
        assertTrue(attempts.last().replay, "vote-service answered 200 with Idempotent-Replay: true")
        assertTrue(
            m.recorder.states().none { it.voteStatus == "Could not send vote" },
            "never showed Could not send vote",
        )
        val counted = votesFrom("member-a")
        assertEquals(1, counted.size)
        assertEquals("option-b", counted.single().optionId)
        assertEquals(attempts.first().idempotencyKey, counted.single().idempotencyKey)
        m.waitForText("poll-count--option-b", "1")
    }

    @Test
    @Scenario("VOTE-004")
    fun VOTE_004_voteArrivingAfterPollCloseIsNotCountedAndTheMemberIsTold() {
        val s = m.start(Env.VOTE_003)

        // t+0ms ad_break_end, poll_open
        s.advanceTo(0)
        m.waitForGone("ad-overlay")
        m.waitForTag("poll-panel")

        // t+2000ms hold_vote_requests (the app's OkHttp interceptor holds them before vote-service)
        s.advanceTo(2000)
        m.votes.hold()

        // t+2100ms vote option-b
        s.advanceTo(2100)
        tap("poll-option--option-b")
        m.compose.waitUntil(Env.WAIT_MS) { m.votes.held() == 1 }
        m.waitForText("poll-vote-status", "Vote sent")
        assertTrue(votesFrom("member-a").isEmpty(), "the request is held: vote-service has no vote")

        // t+30000ms poll_close (vote-service applied seq 3)
        s.advanceTo(30000)
        m.waitForText("poll-results-label", "Results")
        assertFalse(m.exists("poll-countdown"))
        assertTrue(
            listOf("a", "b", "c").none {
                Ui
                    .node(
                        m.compose,
                        "poll-option--option-$it",
                    ).fetchSemanticsNode()
                    .config
                    .contains(androidx.compose.ui.semantics.SemanticsActions.OnClick)
            },
            "result rows cannot be selected",
        )

        // t+30100ms release_vote_requests: the held request reaches vote-service after the close
        s.advanceTo(30100)
        m.votes.release()
        m.waitForText("poll-vote-status", "Poll closed: vote not counted")
        assertEquals(
            409,
            m.votes
                .attempts()
                .last()
                .status,
        )
        assertTrue(m.recorder.states().none { it.voteStatus == "Voted" }, "never showed Voted")
        assertTrue(votesFrom("member-a").isEmpty())
        assertEquals(0, m.stack.poll("poll-1").total)
        listOf("a", "b", "c").forEach { assertEquals("0", m.text("poll-count--option-$it")) }
    }

    @Test
    @Scenario("VOTE-005")
    fun VOTE_005_pollOpenedDuringAdBreakStaysHiddenUntilTheAdEnds() = pollOpenedDuringAdBreakStaysHidden(Overlay.V1)

    @Test
    @Scenario("VOTE-005")
    fun VOTE_005_pollOpenedDuringAdBreakStaysHiddenUntilTheAdEnds__overlay_v2() =
        pollOpenedDuringAdBreakStaysHidden(Overlay.V2)

    private fun pollOpenedDuringAdBreakStaysHidden(overlay: Overlay) {
        val s = m.start(Env.POLL_DURING_AD, overlay = overlay, traced = Traced("VOTE-005"))
        assertTrue(m.exists("ad-overlay"), "ad-overlay is visible at scenario start")

        // t+0ms poll_open (seq 1) while the ad break plays
        s.advanceTo(0)
        // The app received poll_open: its feed item is on screen. Then the next frames are checked.
        m.waitForFeedItem("evt-0001")
        m.compose.waitForIdle()
        assertTrue(m.exists("ad-overlay"), "ad-overlay is still visible after poll_open")
        assertFalse(m.exists("poll-panel"), "poll-panel does not exist while ad-overlay is visible (R-01)")
        assertEquals("ad", m.text("player-state"))

        // t+5000ms ad_break_end (seq 2)
        s.advanceTo(5000)
        m.waitForGone("ad-overlay")
        m.waitForTag("poll-panel")
        Checks.pollAppearsWithinOneFrameOfTheAdEnding(m)
        Checks.firstOptionHasFocusAndIsReadFirst(m)
    }
}
