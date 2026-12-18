package org.matchday.live.core.pact

import au.com.dius.pact.consumer.dsl.DslPart
import au.com.dius.pact.consumer.dsl.LambdaDsl.newJsonBody
import au.com.dius.pact.consumer.dsl.LambdaDslObject
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.AfterClass
import org.junit.Test
import org.matchday.live.core.FeedKind
import org.matchday.live.core.GameAction
import org.matchday.live.core.GameState
import org.matchday.live.core.LiveMessage
import org.matchday.live.core.MatchApi
import org.matchday.live.core.MatchSettings
import org.matchday.live.core.MatchStore
import org.matchday.live.core.PollConfigWire
import org.matchday.live.core.PollOption
import org.matchday.live.core.PollPanelPhase
import org.matchday.live.core.PollPhase
import org.matchday.live.core.PollRuntime
import org.matchday.live.core.Score
import org.matchday.live.core.TimeResponse
import org.matchday.live.core.parseLiveMessage
import org.matchday.live.core.periodLabel
import org.matchday.live.core.reduceGame
import org.matchday.live.core.support.ConsumerPact
import org.matchday.live.core.support.FakeHttp
import org.matchday.live.core.support.FakeTransport
import org.matchday.live.core.support.JdkHttp
import org.matchday.live.core.support.Msg
import org.matchday.live.core.support.VirtualTime
import org.matchday.live.core.support.VoteMsg
import org.matchday.live.core.support.event
import org.matchday.live.core.support.goal
import org.matchday.live.core.support.payloadOf
import org.matchday.live.core.support.pollsJson
import org.matchday.live.core.support.snapshot
import org.matchday.live.core.support.snapshotJson
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/*
 * Android's contract with live-sim (contracts/pacts/android-live-sim.json, ADR
 * 0013 phase 5B). Every message :core handles from GET /live (the snapshot,
 * the snapshot with reset, resumed, and each of the ten event types it
 * applies) and the two HTTP calls it makes (GET /polls, GET /time) go through
 * :core's real decoders, reducer, live client and store, and each test asserts
 * what the client does. live-sim's provider test replays every interaction
 * from its real engine.
 *
 * Descriptions and provider states are tv-web's (contracts/provider-states.yaml):
 * the same message means the same in every pact. The bodies hold only what
 * Messages.kt reads: type matchers for values the client shows or counts,
 * exact values for what it switches on.
 */

private const val STATE_POLL_OPEN = "the half-time poll of full-match-demo is open"
private const val STATE_NEW_RUN = "full-match-demo has a new run and the client was on the previous one"
private const val STATE_RESUME = "full-match-demo has emitted events up to the first goal"
private const val STATE_EVENT = "full-match-demo emits an event"
private const val STATE_LOADED = "full-match-demo is loaded"

private const val POLL = "poll-half-time"
private const val QUESTION = "Who had the better first half?"

private val HALF_TIME_POLL =
    PollConfigWire(
        id = POLL,
        question = QUESTION,
        options =
            listOf(
                PollOption("option-a", "Lumen Bay Lanterns"),
                PollOption("option-b", "Ironvale Foxes"),
                PollOption("option-c", "Even"),
            ),
        durationMs = 30000,
    )

private fun body(build: (LambdaDslObject) -> Unit): DslPart = newJsonBody { build(it) }.build()

private fun LambdaDslObject.team(
    name: String,
    id: String,
    teamName: String,
    short: String,
) {
    `object`(name) {
        it.stringType("id", id)
        it.stringType("name", teamName)
        it.stringType("short_name", short)
    }
}

/** The snapshot fields Android reads (SnapshotWire in Messages.kt). Not ad_break.started_at_ms. */
private fun LambdaDslObject.snapshotBody(
    run: Int,
    virtualMs: Int,
    lastSeq: Int,
    score: Pair<Int, Int>,
    period: String,
    clock: Int,
    poll: (LambdaDslObject) -> Unit,
) {
    `object`("snapshot") { s ->
        s.integerType("run", run)
        s.integerType("virtual_ms", virtualMs)
        s.integerType("last_seq", lastSeq)
        s.`object`("match") { m ->
            m.team("home", "lumen-bay", "Lumen Bay Lanterns", "LBL")
            m.team("away", "ironvale", "Ironvale Foxes", "IVF")
            m.`object`("score") {
                it.integerType("home", score.first)
                it.integerType("away", score.second)
            }
            m.stringType("period", period) // shown as it is when unknown: the type is enough
            m.integerType("match_clock_ms", clock)
        }
        s.`object`("ad_break") { it.booleanType("active", false) }
        s.`object`("poll", poll)
        // The kill switch: Android hides voting when polls.enabled is false.
        s.`object`("flags") { it.booleanType("polls.enabled", true) }
    }
}

/** Android state before an event: the full-match-demo teams, 1-0 unless overridden, in [period], poll configs known. */
private fun stateBefore(
    period: String,
    home: Int = 1,
    adActive: Boolean = false,
): GameState {
    val withConfigs = reduceGame(GameState.INITIAL, GameAction.ApplyPollConfigs(listOf(HALF_TIME_POLL)))
    val snap = snapshot(snapshotJson(lastSeq = 0, period = period, home = home, away = 0, adActive = adActive))
    return reduceGame(withConfigs, GameAction.ApplySnapshot(snap, reset = false))
}

private fun apply(
    state: GameState,
    text: String,
): GameState =
    when (val message = parseLiveMessage(text)) {
        is LiveMessage.SnapshotMessage -> reduceGame(state, GameAction.ApplySnapshot(message.snapshot, message.reset))
        is LiveMessage.Event -> reduceGame(state, GameAction.ApplyEvents(listOf(message.event)))
        else -> throw AssertionError("Android could not read $text as a state message")
    }

/** The whole store over fakes: real clients, reducers and view model; fake sockets and HTTP, virtual time. */
@OptIn(ExperimentalCoroutinesApi::class)
private class Store(
    scope: TestScope,
) {
    val time = VirtualTime(scope)
    val transport = FakeTransport()
    val store =
        MatchStore(
            settings = MatchSettings("member-a", "http://sim.test:4000", "http://vote.test:4100"),
            liveTransport = transport,
            http = FakeHttp(pollsBody = pollsJson(HALF_TIME_POLL)),
            scheduler = time.scheduler,
            monotonic = { 0L },
            newKey = { pollId -> "member-a.$pollId.key" },
        )

    fun liveSocket() = transport.sockets.last { it.url.startsWith("ws://sim.test") }

    fun voteSocket() = transport.sockets.last { it.url.startsWith("ws://vote.test") }

    /** Starts the store: GET /polls and /time answer, both sockets open. */
    fun start() {
        store.start()
        time.run()
    }
}

class LiveSimPactTest {
    companion object {
        private val pact = ConsumerPact("live-sim")

        @JvmStatic
        @AfterClass
        fun writePact() {
            pact.write()
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `a snapshot with a poll open - the store draws the score, the open poll and voting`() {
        pact.message(
            description = "a snapshot with the half-time poll open",
            state = STATE_POLL_OPEN,
            body =
                body { o ->
                    o.stringValue("type", "snapshot")
                    o.snapshotBody(run = 1, virtualMs = 2_760_000, lastSeq = 6, score = 1 to 0, period = "half_time", clock = 2_700_000) { p ->
                        p.stringType("id", POLL)
                        p.stringType("question", QUESTION)
                        p.minArrayLike("options", 1) {
                            it.stringType("id", "option-a")
                            it.stringType("label", "Lumen Bay Lanterns")
                        }
                        p.stringValue("state", "open") // the client branches on it
                        p.integerType("opened_at_ms", 2_760_000)
                        p.integerType("closes_at_ms", 2_790_000)
                    }
                },
        ) { text ->
            runTest {
                val env = Store(this)
                env.start()
                env.liveSocket().send(text)
                env.voteSocket().send(VoteMsg.tallySnapshot())
                env.time.paint()
                val ui = env.store.state.value
                assertFalse(ui.connectionDown)
                val match = assertNotNull(ui.match)
                assertEquals(1 to 0, match.homeScore to match.awayScore)
                assertEquals(periodLabel("half_time"), match.period)
                val poll = assertNotNull(ui.poll, "polls.enabled is true and the poll is open: voting shows")
                assertEquals(POLL, poll.id)
                assertEquals(QUESTION, poll.question)
                assertEquals(PollPanelPhase.OPEN, poll.phase)
                assertTrue(poll.selectable)
                env.store.stop()
            }
        }
    }

    @Test
    fun `a snapshot with reset - the client drops the old run (feed, polls) and starts again`() {
        pact.message(
            description = "a snapshot with reset after a new run",
            state = STATE_NEW_RUN,
            body =
                body { o ->
                    o.stringValue("type", "snapshot")
                    o.booleanValue("reset", true)
                    o.snapshotBody(run = 2, virtualMs = 0, lastSeq = 0, score = 0 to 0, period = "pre_match", clock = 0) { p ->
                        p.nullValue("id")
                        p.nullValue("question")
                        p.array("options") { }
                        p.stringValue("state", "none")
                        p.nullValue("opened_at_ms")
                        p.nullValue("closes_at_ms")
                    }
                },
        ) { text ->
            val before = apply(stateBefore("first_half"), Msg.event(event(1, "poll_open", payloadOf("poll_id" to POLL))))
            assertEquals(1, before.feed.size)
            val state = apply(before, text)
            assertEquals(2, state.run)
            assertEquals(emptyList(), state.feed)
            assertEquals(emptyMap(), state.polls)
            assertEquals(null, state.currentPollId)
            assertEquals("pre_match", state.match?.period)
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `resumed - the store keeps its state and applies the events that follow`() {
        pact.message(
            description = "a resume on the same run",
            state = STATE_RESUME,
            body =
                body { o ->
                    o.stringValue("type", "resumed")
                    o.integerType("from_seq", 1)
                    o.integerType("run", 1)
                },
        ) { text ->
            runTest {
                val env = Store(this)
                env.start()
                env.liveSocket().send(Msg.snapshot(snapshotJson(run = 1, lastSeq = 1, period = "first_half", home = 0, away = 0, adActive = false)))
                env.voteSocket().send(VoteMsg.tallySnapshot())
                env.time.paint()
                env.liveSocket().drop(1006)
                env.time.advance(250)
                val second = env.liveSocket()
                assertEquals(mapOf("since" to "1", "run" to "1"), second.query)
                second.send(text)
                second.send(Msg.event(goal(2, "home", at = 754_000)))
                env.time.paint()
                val ui = env.store.state.value
                assertFalse(ui.connectionDown)
                assertEquals(1, ui.match?.homeScore)
                assertEquals(FeedKind.GOAL, ui.feed.first().kind)
                env.store.stop()
            }
        }
    }

    private class EventCase(
        val type: String,
        val seq: Int,
        val at: Int,
        /** Only the payload fields Android reads; none for the events it applies by type alone. */
        val payload: ((LambdaDslObject) -> Unit)?,
        val before: GameState,
        val then: (GameState) -> Unit,
    )

    private fun checkEvent(c: EventCase) {
        pact.message(
            description = "a ${c.type} event",
            state = STATE_EVENT,
            params = mapOf("type" to c.type),
            body =
                body { o ->
                    o.stringValue("type", "event")
                    o.`object`("event") { e ->
                        e.stringType("id", "evt-" + c.seq.toString().padStart(4, '0'))
                        e.integerType("seq", c.seq)
                        e.integerType("at", c.at)
                        e.stringValue("type", c.type) // the client switches on it
                        c.payload?.let { e.`object`("payload", it) }
                    }
                },
        ) { text ->
            val state = apply(c.before, text)
            assertEquals(c.seq.toLong(), state.appliedSeq)
            c.then(state)
        }
    }

    @Test
    fun `a match_start event - kick-off`() =
        checkEvent(
            EventCase("match_start", 1, 0, null, stateBefore("pre_match")) { s ->
                assertEquals("first_half", s.match?.period)
                assertEquals("Kick-off", s.feed.first().text)
            },
        )

    @Test
    fun `a goal event - the score and the feed`() =
        checkEvent(
            EventCase(
                "goal",
                2,
                754_000,
                { p ->
                    p.stringValue("team", "home") // switched on
                    p.stringType("scorer", "A. Brightwater")
                },
                stateBefore("first_half", home = 0),
            ) { s ->
                assertEquals(Score(1, 0), s.match?.score)
                assertEquals("Goal: Lumen Bay Lanterns (A. Brightwater). 1–0", s.feed.first().text)
            },
        )

    @Test
    fun `a half_time event`() =
        checkEvent(
            EventCase("half_time", 3, 2_700_000, null, stateBefore("first_half")) { s ->
                assertEquals("half_time", s.match?.period)
                assertEquals("Half time", s.feed.first().text)
            },
        )

    @Test
    fun `an ad_break_start event`() =
        checkEvent(
            EventCase("ad_break_start", 4, 2_700_000, null, stateBefore("half_time")) { s ->
                assertTrue(s.adBreakActive)
                assertEquals(FeedKind.AD_BREAK_START, s.feed.first().kind)
            },
        )

    @Test
    fun `an ad_break_end event`() =
        checkEvent(
            EventCase("ad_break_end", 5, 2_760_000, null, stateBefore("half_time", adActive = true)) { s ->
                assertFalse(s.adBreakActive)
                assertEquals("Back to the match", s.feed.first().text)
            },
        )

    @Test
    fun `a poll_open event - the poll opens with its close time`() =
        checkEvent(
            EventCase("poll_open", 6, 2_760_000, { it.stringType("poll_id", POLL) }, stateBefore("half_time")) { s ->
                assertEquals(POLL, s.currentPollId)
                assertEquals(PollRuntime(PollPhase.OPEN, 2_760_000, 2_790_000), s.polls[POLL])
                assertEquals("Poll open: $QUESTION", s.feed.first().text)
            },
        )

    @Test
    fun `a poll_close event`() =
        checkEvent(
            EventCase("poll_close", 7, 2_790_000, { it.stringType("poll_id", POLL) }, stateBefore("half_time")) { s ->
                assertEquals(PollPhase.CLOSED, s.polls[POLL]?.phase)
                assertEquals("Poll closed: $QUESTION", s.feed.first().text)
            },
        )

    @Test
    fun `a match_resume event`() =
        checkEvent(
            EventCase("match_resume", 8, 3_600_000, null, stateBefore("half_time")) { s ->
                assertEquals("second_half", s.match?.period)
            },
        )

    @Test
    fun `a match_end event`() =
        checkEvent(
            EventCase("match_end", 10, 6_300_000, null, stateBefore("second_half")) { s ->
                assertEquals("full_time", s.match?.period)
                assertEquals("Full time", s.feed.first().text)
            },
        )

    @Test
    fun `a flag_change event - the kill switch`() =
        checkEvent(
            EventCase(
                "flag_change",
                11,
                6_300_000,
                { p ->
                    p.stringType("name", "polls.enabled")
                    p.booleanType("enabled", false)
                },
                stateBefore("full_time"),
            ) { s -> assertEquals(false, s.flags["polls.enabled"]) },
        )

    @Test
    fun `GET polls - the client knows every poll before its poll_open`() {
        pact.http(
            description = "a request for every poll",
            state = STATE_LOADED,
            interaction = { i ->
                i
                    .withRequest { it.method("GET").path("/polls") }
                    .willRespondWith { r ->
                        r.status(200).body(
                            body { o ->
                                o.minArrayLike("polls", 1) { p ->
                                    p.stringType("id", POLL)
                                    p.stringType("question", QUESTION)
                                    p.minArrayLike("options", 1) {
                                        it.stringType("id", "option-a")
                                        it.stringType("label", "Lumen Bay Lanterns")
                                    }
                                    p.integerType("duration_ms", 30000)
                                }
                            },
                        )
                    }
            },
        ) { url ->
            val polls = runBlocking { MatchApi(MatchSettings("member-a", url, url), JdkHttp()).getPolls() }
            assertEquals(listOf(PollConfigWire(POLL, QUESTION, listOf(PollOption("option-a", "Lumen Bay Lanterns")), 30000)), polls)
            val state = reduceGame(GameState.INITIAL, GameAction.ApplyPollConfigs(polls))
            assertEquals(30000L, state.pollConfigs[POLL]?.durationMs)
        }
    }

    @Test
    fun `GET time - the client syncs its server clock`() {
        pact.http(
            description = "a request for the server time",
            state = STATE_LOADED,
            interaction = { i ->
                i
                    .withRequest { it.method("GET").path("/time") }
                    .willRespondWith { r ->
                        r.status(200).body(
                            body { o ->
                                o.integerType("virtual_ms", 0)
                                o.booleanType("running", false)
                                o.stringType("mode", "manual")
                            },
                        )
                    }
            },
        ) { url ->
            val time = runBlocking { MatchApi(MatchSettings("member-a", url, url), JdkHttp()).getTime() }
            assertIs<TimeResponse>(time)
            assertEquals(TimeResponse(0, false, "manual"), time)
        }
    }
}
