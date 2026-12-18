package org.matchday.live.core.pact

import au.com.dius.pact.consumer.dsl.DslPart
import au.com.dius.pact.consumer.dsl.HttpInteractionBuilder
import au.com.dius.pact.consumer.dsl.LambdaDsl.newJsonBody
import au.com.dius.pact.consumer.dsl.LambdaDslObject
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.AfterClass
import org.junit.Test
import org.matchday.live.core.ConnectionStatus
import org.matchday.live.core.CoroutineScheduler
import org.matchday.live.core.MatchApi
import org.matchday.live.core.MatchSettings
import org.matchday.live.core.PollTally
import org.matchday.live.core.SendVote
import org.matchday.live.core.TallyState
import org.matchday.live.core.VoteClient
import org.matchday.live.core.VoteFlow
import org.matchday.live.core.VoteResponse
import org.matchday.live.core.VoteStatus
import org.matchday.live.core.parseVoteAccepted
import org.matchday.live.core.support.ConsumerPact
import org.matchday.live.core.support.FakeTransport
import org.matchday.live.core.support.JdkHttp
import org.matchday.live.core.support.VirtualTime
import org.matchday.live.core.support.VoteMsg
import java.util.concurrent.Executors
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertSame

/*
 * Android's contract with vote-service (contracts/pacts/android-vote-service.json,
 * ADR 0013 phase 5B). Every message :core handles from vote-service GET /live
 * (tally_snapshot, poll_state, tally) goes through its real decoder and
 * VoteClient, and the vote POST goes through its real MatchApi (over real
 * HTTP to Pact's mock server) and VoteFlow, for each answer the client acts
 * on: 201 counted, 200 idempotent replay, 409 already_voted, 409 poll_closed.
 * `final` on the last tally is not here: Android decodes it but does nothing
 * with it (vote-service's own examples check it, ADR 0013).
 *
 * Descriptions and provider states are tv-web's (contracts/provider-states.yaml).
 */

private const val POLL = "poll-1"
private val VOTED =
    mapOf(
        "member_id" to "member-a",
        "option_id" to "option-a",
        "idempotency_key" to "member-a.poll-1.0f3c9a7e",
    )

private fun body(build: (LambdaDslObject) -> Unit): DslPart = newJsonBody { build(it) }.build()

/** VoteClient over a fake socket on virtual time; every tally state it publishes. */
@OptIn(ExperimentalCoroutinesApi::class)
private fun tallies(
    scope: kotlinx.coroutines.test.TestScope,
    vararg messages: String,
): Pair<List<TallyState>, List<ConnectionStatus>> {
    val time = VirtualTime(scope)
    val transport = FakeTransport()
    val published = mutableListOf<TallyState>()
    val statuses = mutableListOf<ConnectionStatus>()
    val client = VoteClient("ws://vote.test:4100/live", transport, time.scheduler, { published += it }, { statuses += it })
    client.start()
    messages.forEach { transport.last().send(it) }
    time.run()
    client.stop()
    return published to statuses
}

private fun tally(
    state: String?,
    counts: Map<String, Int>,
    version: Long,
) = PollTally(POLL, state, counts, counts.values.sum(), version)

/**
 * Sends one vote through the real MatchApi (JDK HTTP) and VoteFlow on a real
 * single-thread scheduler; returns the flow's final status and every answer.
 */
private fun vote(
    url: String,
    key: String,
    option: String,
): Pair<VoteStatus, List<VoteResponse>> {
    val executor = Executors.newSingleThreadExecutor()
    val dispatcher = executor.asCoroutineDispatcher()
    val scope = CoroutineScope(dispatcher)
    try {
        val api = MatchApi(MatchSettings("member-a", url, url), JdkHttp())
        val answers = mutableListOf<VoteResponse>()
        val done = CompletableDeferred<VoteStatus>()
        val flow =
            VoteFlow(
                pollId = POLL,
                memberId = "member-a",
                sender = SendVote { request -> api.send(request).also { answers += it } },
                scheduler = CoroutineScheduler(scope) { },
                newKey = { key },
                onChange = { if (it !is VoteStatus.Sending) done.complete(it) },
            )
        return runBlocking {
            withContext(dispatcher) { flow.vote(option) }
            // A bound on waiting for the condition, not a sleep: the answer comes from a local server.
            withTimeout(30_000) { done.await() } to answers
        }
    } finally {
        scope.cancel()
        executor.shutdown()
    }
}

private fun HttpInteractionBuilder.votePost(
    key: String,
    option: String,
): HttpInteractionBuilder =
    withRequest {
        it
            .method("POST")
            .path("/polls/$POLL/votes")
            .header("content-type", "application/json")
            .header("Idempotency-Key", key)
            .body("""{"member_id":"member-a","option_id":"$option"}""", "application/json")
    }

/** The 201 / 200 body: Android reads all five fields to take option_id from it (parseVoteAccepted). */
private fun acceptedBody(option: String) =
    body { o ->
        o.stringType("vote_id", "vote-1")
        o.stringType("poll_id", POLL)
        o.stringType("member_id", "member-a")
        o.stringType("option_id", option)
        o.integerType("accepted_at_seq", 2)
    }

class VoteServicePactTest {
    companion object {
        private val pact = ConsumerPact("vote-service")

        @JvmStatic
        @AfterClass
        fun writePact() {
            pact.write()
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `tally_snapshot - the client replaces its tallies with every poll it lists and is connected`() {
        pact.message(
            description = "a tally snapshot with one open poll",
            state = "poll-1 is open and a member voted",
            params = VOTED,
            body =
                body { o ->
                    o.stringValue("type", "tally_snapshot")
                    o.minArrayLike("polls", 1) { p ->
                        p.stringType("poll_id", POLL)
                        p.stringValue("state", "open") // the client orders states: not_open < open < closed
                        p.`object`("counts") { it.integerType("option-a", 1) }
                        p.integerType("total", 1)
                        p.integerType("version", 1)
                    }
                },
        ) { text ->
            runTest {
                val (published, statuses) = tallies(this, text)
                assertEquals(listOf(mapOf(POLL to tally("open", mapOf("option-a" to 1), 1))), published)
                assertEquals(listOf(ConnectionStatus.CONNECTING, ConnectionStatus.CONNECTED), statuses)
            }
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `poll_state open - the client marks the poll open`() {
        pact.message(
            description = "a poll_state that opens poll-1",
            state = "poll-1 opens",
            body =
                body { o ->
                    o.stringValue("type", "poll_state")
                    o.stringType("poll_id", POLL)
                    o.stringValue("state", "open")
                    o.integerType("version", 0)
                },
        ) { text ->
            runTest {
                val (published, _) = tallies(this, VoteMsg.tallySnapshot(), text)
                assertEquals(mapOf(POLL to tally("open", emptyMap(), 0)), published.last())
            }
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `poll_state closed - the client marks the poll closed and keeps its counts`() {
        pact.message(
            description = "a poll_state that closes poll-1",
            state = "poll-1 closes after a vote",
            params = mapOf("option_id" to "option-a"),
            body =
                body { o ->
                    o.stringValue("type", "poll_state")
                    o.stringType("poll_id", POLL)
                    o.stringValue("state", "closed")
                    o.integerType("version", 1)
                },
        ) { text ->
            runTest {
                val open = VoteMsg.tallySnapshot(VoteMsg.tallyJson(POLL, "open", mapOf("option-a" to 1), version = 1))
                val (published, _) = tallies(this, open, text)
                assertEquals(mapOf(POLL to tally("closed", mapOf("option-a" to 1), 1)), published.last())
            }
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `tally - the client shows the new counts, and keeps a higher version it already has`() {
        pact.message(
            description = "a tally after a vote",
            state = "a vote is accepted in poll-1",
            params = mapOf("option_id" to "option-a"),
            body =
                body { o ->
                    o.stringValue("type", "tally")
                    o.stringType("poll_id", POLL)
                    o.`object`("counts") { it.integerType("option-a", 1) }
                    o.integerType("total", 1)
                    o.integerType("version", 1)
                },
        ) { text ->
            runTest {
                val open = VoteMsg.tallySnapshot(VoteMsg.tallyJson(POLL, "open", mapOf("option-a" to 0), version = 0))
                val (published, _) = tallies(this, open, text)
                assertEquals(mapOf(POLL to tally("open", mapOf("option-a" to 1), 1)), published.last())

                val newer = VoteMsg.tallySnapshot(VoteMsg.tallyJson(POLL, "open", mapOf("option-a" to 5), version = 5))
                val (afterNewer, _) = tallies(this, newer, text)
                assertSame(afterNewer.single(), afterNewer.last(), "a stale tally publishes nothing (R-04)")
            }
        }
    }

    @Test
    fun `201 - the vote is counted and the client shows Voted with the option the server counted`() {
        val key = VOTED.getValue("idempotency_key")
        pact.http(
            description = "a vote that is counted",
            state = "poll-1 is open",
            interaction = { i -> i.votePost(key, "option-a").willRespondWith { it.status(201).body(acceptedBody("option-a")) } },
        ) { url ->
            val (status, answers) = vote(url, key, "option-a")
            assertEquals(VoteStatus.Voted("option-a"), status)
            assertNotNull(parseVoteAccepted(answers.single().body), "the client read the server's answer, not its own guess")
        }
    }

    @Test
    fun `200 - the same key again (a retry after a lost answer) is the idempotent replay and the client shows Voted`() {
        val key = VOTED.getValue("idempotency_key")
        pact.http(
            description = "the same vote again with the same key",
            state = "poll-1 is open and a member voted",
            params = VOTED,
            interaction = { i -> i.votePost(key, "option-a").willRespondWith { it.status(200).body(acceptedBody("option-a")) } },
        ) { url ->
            val (status, answers) = vote(url, key, "option-a")
            assertEquals(VoteStatus.Voted("option-a"), status)
            assertNotNull(parseVoteAccepted(answers.single().body))
        }
    }

    @Test
    fun `409 already_voted - the client shows the first vote, not the new one`() {
        val key = "member-a.poll-1.5b21d4c8"
        pact.http(
            description = "a second vote from a member who already voted",
            state = "poll-1 is open and a member voted",
            params = VOTED,
            interaction = { i ->
                i.votePost(key, "option-b").willRespondWith { r ->
                    r.status(409).body(
                        body { o ->
                            o.stringValue("error", "already_voted")
                            o.stringType("option_id", "option-a")
                        },
                    )
                }
            },
        ) { url ->
            assertEquals(VoteStatus.AlreadyVoted("option-a"), vote(url, key, "option-b").first)
        }
    }

    @Test
    fun `409 poll_closed - the vote was not counted, the client says so and does not retry`() {
        val key = "member-a.poll-1.77d0e2a1"
        pact.http(
            description = "a vote after the poll closed",
            state = "poll-1 is closed",
            interaction = { i ->
                i.votePost(key, "option-b").willRespondWith { r ->
                    r.status(409).body(body { it.stringValue("error", "poll_closed") })
                }
            },
        ) { url ->
            val (status, answers) = vote(url, key, "option-b")
            assertEquals(VoteStatus.PollClosed("option-b"), status)
            assertEquals(1, answers.size)
        }
    }
}
