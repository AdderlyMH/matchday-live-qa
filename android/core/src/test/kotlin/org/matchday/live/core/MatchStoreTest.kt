package org.matchday.live.core

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Test
import org.matchday.live.core.support.AD_BREAK_END
import org.matchday.live.core.support.FakeHttp
import org.matchday.live.core.support.FakeSocket
import org.matchday.live.core.support.FakeTransport
import org.matchday.live.core.support.Msg
import org.matchday.live.core.support.POLL_1
import org.matchday.live.core.support.POLL_CLOSE
import org.matchday.live.core.support.POLL_OPEN
import org.matchday.live.core.support.VirtualTime
import org.matchday.live.core.support.VoteMsg
import org.matchday.live.core.support.accepted
import org.matchday.live.core.support.event
import org.matchday.live.core.support.flagOff
import org.matchday.live.core.support.goal
import org.matchday.live.core.support.payloadOf
import org.matchday.live.core.support.pollsJson
import org.matchday.live.core.support.snapshotJson
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val OPTION_A = "poll-option--option-a"
private const val OPTION_B = "poll-option--option-b"

/** The whole store over fakes: real clients, reducers and focus plan; fake sockets, HTTP and frames. */
@OptIn(ExperimentalCoroutinesApi::class)
private class StoreEnv(
    scope: TestScope,
    member: String = "member-a",
    polls: String = pollsJson(POLL_1),
) {
    val time = VirtualTime(scope)
    val transport = FakeTransport()
    val http = FakeHttp(pollsBody = polls)
    var mono = 0L
    private var keys = 0
    val store =
        MatchStore(
            settings = MatchSettings(member, "http://sim.test:4000", "http://vote.test:4100"),
            liveTransport = transport,
            http = http,
            scheduler = time.scheduler,
            monotonic = { mono },
            newKey = { pollId -> "test-key-$pollId-${++keys}" },
        )

    /** Every state the store published, in order (an unconfined collector sees each one). */
    val states = mutableListOf<UiState>()

    init {
        scope.backgroundScope.launch(UnconfinedTestDispatcher(scope.testScheduler)) {
            store.state.collect { states += it }
        }
    }

    val ui: UiState get() = store.state.value

    fun liveSocket(): FakeSocket = transport.sockets.last { it.url.startsWith("ws://sim.test") }

    fun voteSocket(): FakeSocket = transport.sockets.last { it.url.startsWith("ws://vote.test") }

    /** Starts the store and answers both sockets: a live-sim snapshot and an empty tally snapshot. */
    fun connect(first: JsonObject = snapshotJson()) {
        store.start()
        time.run()
        liveSocket().send(Msg.snapshot(first))
        voteSocket().send(VoteMsg.tallySnapshot())
        time.paint()
    }

    /** Sends live-sim messages in this order, all before the next frame. */
    fun sendLive(vararg messages: String) = messages.forEach { liveSocket().send(it) }

    fun paint() = time.paint()

    /** The ad break ends and poll-1 opens. */
    fun pollOpen(): StoreEnv {
        connect()
        sendLive(Msg.event(AD_BREAK_END), Msg.event(POLL_OPEN))
        paint()
        return this
    }

    fun activate(id: String) {
        store.activate(id)
        time.run()
    }
}

class MatchStoreTest {
    @Test
    fun `R-01 the poll config is fetched before the first live connection`() =
        runTest {
            val env = StoreEnv(this)
            env.store.start()
            assertEquals(1, env.transport.sockets.size) // only the vote socket so far
            env.time.run()
            assertEquals(listOf("http://sim.test:4000/polls", "http://sim.test:4000/time"), env.http.requests.map { it.url })
            assertEquals("ws://sim.test:4000/live", env.liveSocket().url)
            assertEquals("ws://vote.test:4100/live", env.voteSocket().url)
        }

    @Test
    fun `R-01 a burst is published as one state - nothing before the frame, exactly one after`() =
        runTest {
            val env = StoreEnv(this)
            env.connect()
            val before = env.states.size
            env.sendLive(Msg.event(AD_BREAK_END), Msg.event(POLL_OPEN))
            assertEquals(before, env.states.size)
            env.paint()
            assertEquals(before + 1, env.states.size)
        }

    @Test
    fun `R-01 in both arrival orders no published state shows both overlays or neither`() =
        runTest {
            for (order in listOf(listOf(AD_BREAK_END, POLL_OPEN), listOf(POLL_OPEN, AD_BREAK_END))) {
                val env = StoreEnv(this)
                env.connect()
                val from = env.states.size
                env.sendLive(*order.map { Msg.event(it) }.toTypedArray())
                env.paint()
                val after = env.states.drop(from)
                assertTrue(after.none { it.adVisible && it.poll != null }, "both overlays: $order")
                assertTrue(after.none { !it.adVisible && it.poll == null }, "neither overlay: $order")
                assertEquals(OPTION_A, env.ui.focus)
                assertEquals(PLAYER_PLAYING, env.ui.playerState)
            }
        }

    @Test
    fun `R-01 R-11 when the poll appears focus moves to the first option`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            assertEquals("poll-1", env.ui.poll?.id)
            assertEquals(OPTION_A, env.ui.focus)
        }

    @Test
    fun `R-03 tapping option-b twice sends exactly one vote, and no other option is sent once voted`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.activate(OPTION_B)
            env.activate(OPTION_B)
            assertEquals("Vote sent", env.ui.poll?.voteStatus)
            env.http.lastVote().respond(201, accepted("option-b"))
            env.time.run()
            assertEquals("Voted", env.ui.poll?.voteStatus)
            assertEquals(1, env.http.votePosts().size)
            assertEquals("""{"member_id":"member-a","option_id":"option-b"}""", env.http.votePosts()[0].body)
            assertEquals("http://vote.test:4100/polls/poll-1/votes", env.http.votePosts()[0].url)
            env.activate(OPTION_A)
            assertEquals(1, env.http.votePosts().size)
        }

    @Test
    fun `the member comes from the settings`() =
        runTest {
            val env = StoreEnv(this, member = "member-z").pollOpen()
            env.activate(OPTION_A)
            assertEquals("""{"member_id":"member-z","option_id":"option-a"}""", env.http.votePosts()[0].body)
        }

    @Test
    fun `R-03 a lost answer is retried with the same Idempotency-Key`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.activate(OPTION_A)
            env.http.lastVote().failNetwork()
            env.time.run()
            env.time.advance(250)
            assertEquals(2, env.http.votePosts().size)
            val keys = env.http.votePosts().map { it.headers["Idempotency-Key"] }
            assertEquals(keys[0], keys[1])
            env.http.lastVote().respond(200, accepted("option-a"))
            env.time.run()
            assertEquals("Voted", env.ui.poll?.voteStatus)
        }

    @Test
    fun `R-11 Back on an open poll is consumed and changes nothing, and activating feed-list does nothing`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.store.focusMoved(OPTION_B)
            val before = env.ui
            assertTrue(env.store.back())
            assertEquals(before, env.ui)
            env.activate("feed-list")
            assertEquals(0, env.http.votePosts().size)
        }

    @Test
    fun `R-11 Back with no poll is consumed and keeps focus on feed-list`() =
        runTest {
            val env = StoreEnv(this)
            env.connect()
            assertTrue(env.store.back())
            assertEquals("feed-list", env.ui.focus)
        }

    @Test
    fun `R-11 after close focus goes to poll-dismiss, and dismissing hides results and focuses feed-list`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.sendLive(Msg.event(POLL_CLOSE))
            env.paint()
            assertEquals(PollPanelPhase.RESULTS, env.ui.poll?.phase)
            assertEquals("poll-dismiss", env.ui.focus)
            env.activate(OPTION_A) // a result row is not a button
            assertEquals(0, env.http.votePosts().size)
            env.activate("poll-dismiss")
            assertNull(env.ui.poll)
            assertEquals("feed-list", env.ui.focus)
        }

    @Test
    fun `R-11 Back while the results show dismisses them and focuses feed-list`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.sendLive(Msg.event(POLL_CLOSE))
            env.paint()
            assertTrue(env.store.back())
            assertNull(env.ui.poll)
            assertEquals("feed-list", env.ui.focus)
        }

    @Test
    fun `R-11 focus moved by the member is kept, and the close still moves it to poll-dismiss`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.store.focusMoved(OPTION_B)
            assertEquals(OPTION_B, env.ui.focus)
            val count = env.states.size
            env.store.focusMoved(OPTION_B) // the same focus again publishes nothing
            assertEquals(count, env.states.size)
            env.sendLive(Msg.event(POLL_CLOSE))
            env.paint()
            assertEquals("poll-dismiss", env.ui.focus)
        }

    @Test
    fun `R-11 focus on feed-list when the poll closes still moves to poll-dismiss`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.store.focusMoved("feed-list")
            assertEquals("feed-list", env.ui.focus)
            env.sendLive(Msg.event(POLL_CLOSE))
            env.paint()
            assertEquals("poll-dismiss", env.ui.focus)
        }

    @Test
    fun `R-06 the kill switch hides the panel, moves focus to feed-list and blocks votes`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.sendLive(Msg.event(flagOff(3)))
            env.paint()
            assertNull(env.ui.poll)
            assertEquals("feed-list", env.ui.focus)
            env.activate(OPTION_A)
            assertEquals(0, env.http.votePosts().size)
        }

    @Test
    fun `R-06 the kill switch stops a scheduled vote retry`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.activate(OPTION_A)
            env.http.lastVote().failNetwork()
            env.time.run()
            assertTrue(250L in env.time.scheduler.delays)
            env.sendLive(Msg.event(flagOff(3)))
            env.paint()
            env.time.advance(10_000)
            assertEquals(1, env.http.votePosts().size)
        }

    @Test
    fun `live tallies from vote-service show as counts`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.voteSocket().send(VoteMsg.tally("poll-1", mapOf("option-a" to 2, "option-c" to 1), 3))
            assertEquals(
                listOf(2, 0, 1),
                env.ui.poll
                    ?.options
                    ?.map { it.count },
            )
        }

    @Test
    fun `connection banner - down until both sockets are up, and again while one reconnects`() =
        runTest {
            val env = StoreEnv(this)
            assertTrue(env.ui.connectionDown)
            env.connect()
            assertFalse(env.ui.connectionDown)
            env.voteSocket().drop(1006)
            assertTrue(env.ui.connectionDown)
            env.time.advance(250)
            env.voteSocket().send(VoteMsg.tallySnapshot())
            assertFalse(env.ui.connectionDown)
        }

    @Test
    fun `R-02 the banner goes in the same state that paints the first snapshot`() =
        runTest {
            val env = StoreEnv(this)
            env.store.start()
            env.time.run()
            env.voteSocket().send(VoteMsg.tallySnapshot())
            env.liveSocket().send(Msg.snapshot())
            env.paint()
            val firstWithMatch = env.states.first { it.match != null }
            assertFalse(firstWithMatch.connectionDown)
        }

    @Test
    fun `announcer - goals and a poll opening are announced, a snapshot is not`() =
        runTest {
            val env = StoreEnv(this)
            env.connect(snapshotJson(adActive = false))
            assertEquals("", env.ui.announcement)
            env.sendLive(Msg.event(goal(1, "away", "K. Ostrander")))
            env.paint()
            assertEquals("Goal for Ironvale Foxes, K. Ostrander. Lumen Bay Lanterns 1, Ironvale Foxes 1.", env.ui.announcement)
            env.sendLive(Msg.event(goal(2, "home")))
            env.paint()
            assertEquals("Goal for Lumen Bay Lanterns. Lumen Bay Lanterns 2, Ironvale Foxes 1.", env.ui.announcement)
            env.sendLive(Msg.event(event(3, "poll_open", payloadOf("poll_id" to "poll-1"))))
            env.paint()
            assertEquals("Poll open: Who will score next?", env.ui.announcement)
        }

    @Test
    fun `R-02 R-04 a goal in the snapshot or a duplicate goal is not announced again`() =
        runTest {
            val env = StoreEnv(this)
            env.connect(snapshotJson(adActive = false, home = 1))
            assertEquals("", env.ui.announcement)
            env.sendLive(Msg.event(goal(1, "home")))
            env.paint()
            val first = env.ui.announcement
            env.sendLive(Msg.event(goal(1, "home")))
            env.paint()
            assertEquals(first, env.ui.announcement)
            assertEquals(2, env.ui.match?.homeScore)
            assertEquals(1, env.ui.feed.count { it.id == "evt-0001" })
        }

    @Test
    fun `R-01 a poll that becomes visible when the ad break ends is announced then`() =
        runTest {
            val env = StoreEnv(this)
            env.connect()
            env.sendLive(Msg.event(event(1, "poll_open", payloadOf("poll_id" to "poll-1"))))
            env.paint()
            assertNull(env.ui.poll)
            env.sendLive(Msg.event(event(2, "ad_break_end")))
            env.paint()
            assertEquals("Poll open: Who will score next?", env.ui.announcement)
            assertEquals(OPTION_A, env.ui.focus)
        }

    @Test
    fun `R-05 the countdown follows GET time (manual mode - frozen between samples)`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            assertEquals("0:30", env.ui.poll?.countdown)
            env.http.timeBody = """{"virtual_ms":2000,"running":false,"mode":"manual"}"""
            env.mono += 5000
            env.time.advance(MatchStore.TIME_SYNC_MS)
            assertEquals("0:28", env.ui.poll?.countdown)
        }

    @Test
    fun `R-05 realtime mode counts down between samples with the monotonic clock`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.http.timeBody = """{"virtual_ms":0,"running":true,"mode":"realtime"}"""
            env.time.advance(MatchStore.TIME_SYNC_MS)
            env.mono += 3000
            env.time.advance(MatchStore.COUNTDOWN_TICK_MS)
            assertEquals("0:27", env.ui.poll?.countdown)
        }

    @Test
    fun `a failed GET time is tried again later`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            val before = env.http.requests.count { it.url.endsWith("/time") }
            env.http.timeBody = """{"nonsense":true}"""
            env.time.advance(MatchStore.TIME_SYNC_MS)
            env.time.advance(MatchStore.TIME_SYNC_MS)
            assertEquals(before + 2, env.http.requests.count { it.url.endsWith("/time") })
        }

    @Test
    fun `R-01 a poll_open for a poll with no config fetches the configs again`() =
        runTest {
            val env = StoreEnv(this, polls = pollsJson())
            env.connect()
            env.http.pollsBody = pollsJson(POLL_1)
            env.sendLive(Msg.event(AD_BREAK_END))
            env.liveSocket().send(Msg.event(POLL_OPEN))
            env.time.run()
            env.paint()
            assertEquals("poll-1", env.ui.poll?.id)
            assertEquals(2, env.http.requests.count { it.url.endsWith("/polls") })
        }

    @Test
    fun `R-01 a failed config fetch for a new poll is asked again with the next batch`() =
        runTest {
            val env = StoreEnv(this, polls = pollsJson())
            env.connect()
            env.http.pollsStatus = 503
            env.sendLive(Msg.event(AD_BREAK_END), Msg.event(POLL_OPEN))
            env.paint()
            env.time.run()
            assertNull(env.ui.poll)
            env.http.pollsStatus = 200
            env.http.pollsBody = pollsJson(POLL_1)
            env.sendLive(Msg.event(goal(3, "home")))
            env.paint()
            env.time.run()
            assertEquals("poll-1", env.ui.poll?.id)
        }

    @Test
    fun `R-02 a new run (4001) drops votes and dismissals, so a poll with the same id starts fresh`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.activate(OPTION_A)
            env.http.lastVote().respond(201, accepted("option-a"))
            env.time.run()
            env.liveSocket().drop(LiveClient.CLOSE_NEW_RUN)
            env.time.run()
            env.sendLive(Msg.snapshot(snapshotJson(run = 2)), Msg.event(AD_BREAK_END), Msg.event(POLL_OPEN))
            env.paint()
            assertEquals("", env.ui.poll?.voteStatus)
            env.activate(OPTION_A)
            assertEquals(2, env.http.votePosts().size)
            val keys = env.http.votePosts().map { it.headers["Idempotency-Key"] }
            assertNotEquals(keys[0], keys[1])
        }

    @Test
    fun `R-02 joining mid-match shows the snapshot state with an empty feed and nothing announced`() =
        runTest {
            val env = StoreEnv(this)
            env.connect(snapshotJson(lastSeq = 4, home = 1, away = 0, period = "half_time"))
            assertEquals(1, env.ui.match?.homeScore)
            assertEquals("Half time", env.ui.match?.period)
            assertEquals("45:00", env.ui.match?.clock)
            assertEquals(PLAYER_AD, env.ui.playerState)
            assertEquals(emptyList(), env.ui.feed)
            assertEquals("", env.ui.announcement)
        }

    @Test
    fun `stop closes both sockets and every timer, including a scheduled vote retry`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.activate(OPTION_A)
            env.http.lastVote().failNetwork()
            env.time.run()
            env.store.stop()
            assertTrue(env.liveSocket().closedByClient)
            assertTrue(env.voteSocket().closedByClient)
            assertEquals(0, env.time.scheduler.pending)
            env.time.advance(60_000)
            assertEquals(1, env.http.votePosts().size)
        }

    @Test
    fun `start twice opens each socket once`() =
        runTest {
            val env = StoreEnv(this)
            env.store.start()
            env.store.start()
            env.time.run()
            assertEquals(2, env.transport.sockets.size)
        }

    // ------------------------------------------------------------ overlay v2 flips (R-07, R-06, docs/adr/0015)

    private fun overlayFlip(
        seq: Long,
        on: Boolean,
    ): String = Msg.event(event(seq, "flag_change", payloadOf("name" to OVERLAY_V2_FLAG, "enabled" to on)))

    @Test
    fun `R-07 R-06 overlay v2 flips mid ad break and mid poll keep the ad, the poll behind it, focus and the announcer`() =
        runTest {
            val env = StoreEnv(this)
            env.connect(snapshotJson(flags = mapOf("polls.enabled" to true, OVERLAY_V2_FLAG to false)))
            assertEquals(1, env.ui.overlayVersion)
            val start = env.ui

            // PARITY-001 seq 1: v1 -> v2 mid ad break. Only the version changes.
            env.sendLive(overlayFlip(1, true))
            env.paint()
            assertEquals(2, env.ui.overlayVersion)
            assertEquals(start, env.ui.copy(overlayVersion = 1))
            assertTrue(env.ui.adVisible)
            assertEquals(PLAYER_AD, env.ui.playerState)

            // seq 2: the kill switch, still mid ad break: exactly the state before the first flip.
            env.sendLive(overlayFlip(2, false))
            env.paint()
            assertEquals(start, env.ui)

            // seq 3 and 4, same tick: the ad ends and the poll waiting behind it opens.
            env.sendLive(
                Msg.event(event(3, "ad_break_end")),
                Msg.event(event(4, "poll_open", payloadOf("poll_id" to "poll-1"))),
            )
            env.paint()
            assertEquals(OPTION_A, env.ui.focus)
            assertEquals("Poll open: Who will score next?", env.ui.announcement)
            val open = env.ui

            // seq 5: v1 -> v2 with the poll open and focused.
            env.sendLive(overlayFlip(5, true))
            env.paint()
            assertEquals(open, env.ui.copy(overlayVersion = 1))
            assertEquals(OPTION_A, env.ui.focus, "the same focus target")

            // Over the whole show: never both layers, focus moved once, one announcement, no vote.
            assertTrue(env.states.none { it.adVisible && it.poll != null })
            assertEquals(listOf(FocusPlan.FALLBACK, OPTION_A), env.states.map { it.focus }.distinct())
            assertEquals(listOf("", "Poll open: Who will score next?"), env.states.map { it.announcement }.distinct())
            assertTrue(env.http.votePosts().isEmpty(), "a flip sends no vote")
        }

    @Test
    fun `R-07 a vote in flight survives a flip - the same request, then the same status`() =
        runTest {
            val env = StoreEnv(this).pollOpen()
            env.store.activate(OPTION_B) // the vote is sent; its answer has not come back yet
            env.paint()
            val sending = env.ui
            assertEquals("Vote sent", sending.poll?.voteStatus)
            env.sendLive(overlayFlip(3, true))
            env.paint()
            assertEquals(2, env.ui.overlayVersion)
            assertEquals(sending, env.ui.copy(overlayVersion = 1), "the same screen, the vote still in flight")
            env.time.run()
            env.paint()
            assertEquals(1, env.http.votePosts().size, "one vote request, never a second")
        }

    @Test
    fun `R-01 a frame between the two messages of one tick publishes one state with neither, then the poll (allowed - within one frame)`() =
        runTest {
            // The same case as the intermittent iOS VOTE-003 [a] run: OkHttp hands each message
            // to the main thread on its own, so a frame can come between ad_break_end and
            // poll_open. Batching is per frame, not per tick; never the ad and the poll together.
            val env = StoreEnv(this)
            env.connect()
            val from = env.states.size
            env.sendLive(Msg.event(AD_BREAK_END))
            env.paint()
            env.sendLive(Msg.event(POLL_OPEN))
            env.paint()
            val shown =
                env.states.drop(from).map {
                    when {
                        it.adVisible && it.poll != null -> "ad+poll"
                        it.adVisible -> "ad"
                        it.poll != null -> "poll"
                        else -> "-"
                    }
                }
            assertEquals(listOf("-", "poll"), shown)
            assertEquals(OPTION_A, env.ui.focus)
        }
}
