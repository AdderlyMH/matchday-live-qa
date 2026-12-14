package org.matchday.live.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.matchday.live.core.support.VirtualTime
import org.matchday.live.core.support.accepted
import java.io.IOException
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A vote endpoint the test answers by hand, one request at a time. */
private class FakeEndpoint : SendVote {
    class Pending(
        val request: VoteRequest,
        private val answer: CompletableDeferred<VoteResponse>,
    ) {
        fun resolve(
            status: Int,
            body: String?,
        ) {
            answer.complete(VoteResponse(status, body))
        }

        fun reject() {
            answer.completeExceptionally(IOException("connection reset"))
        }
    }

    val requests = mutableListOf<Pending>()

    override suspend fun send(request: VoteRequest): VoteResponse {
        val answer = CompletableDeferred<VoteResponse>()
        requests += Pending(request, answer)
        return answer.await()
    }

    fun last() = requests.lastOrNull() ?: error("no request sent")
}

private class FlowEnv(
    scope: TestScope,
) {
    val time = VirtualTime(scope)
    val endpoint = FakeEndpoint()
    val statuses = mutableListOf<VoteStatus>()
    var keysMade = 0
    val flow = VoteFlow("poll-1", "member-a", endpoint, time.scheduler, { "key-${++keysMade}" }, { statuses += it })

    /** Starts a vote and lets the request reach the endpoint. */
    fun vote(optionId: String): Boolean = flow.vote(optionId).also { time.run() }

    /** Answers the last request and lets the flow handle the answer. */
    fun answer(
        status: Int,
        body: String?,
    ) {
        endpoint.last().resolve(status, body)
        time.run()
    }

    fun networkError() {
        endpoint.last().reject()
        time.run()
    }
}

class VoteFlowTest {
    @Test
    fun `R-03 sends member, option and an Idempotency-Key - Vote sent, then Voted on 201`() =
        runTest {
            val env = FlowEnv(this)
            assertTrue(env.vote("option-b"))
            assertEquals(VoteStatus.Sending("option-b", 1), env.flow.status)
            assertEquals("Vote sent", voteStatusText(env.flow.status))
            assertEquals(VoteRequest("poll-1", "member-a", "option-b", "key-1"), env.endpoint.last().request)
            env.answer(201, accepted("option-b"))
            assertEquals(VoteStatus.Voted("option-b"), env.flow.status)
            assertEquals("Voted", voteStatusText(env.flow.status))
            assertEquals(listOf(VoteStatus.Sending("option-b", 1), VoteStatus.Voted("option-b")), env.statuses)
        }

    @Test
    fun `R-03 a 200 idempotent replay also means Voted, even with a body it cannot read`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-a")
            env.answer(200, "not json")
            assertEquals(VoteStatus.Voted("option-a"), env.flow.status)
        }

    @Test
    fun `R-03 a network error retries with the SAME key, with backoff, then Voted on the replay`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-b")
            env.networkError()
            assertEquals(VoteStatus.Sending("option-b", 1), env.flow.status)
            assertEquals(listOf(250L), env.time.scheduler.delays)
            env.time.advance(250)
            assertEquals(2, env.endpoint.requests.size)
            assertEquals(VoteStatus.Sending("option-b", 2), env.flow.status)
            env.answer(503, """{"error":"injected_failure"}""")
            assertEquals(listOf(500L), env.time.scheduler.delays)
            env.time.advance(500)
            env.answer(200, accepted("option-b"))
            assertEquals(VoteStatus.Voted("option-b"), env.flow.status)
            assertEquals(
                setOf("key-1"),
                env.endpoint.requests
                    .map { it.request.idempotencyKey }
                    .toSet(),
            )
            assertEquals(1, env.keysMade)
        }

    @Test
    fun `R-03 after 5 failed attempts it stops - Could not send vote`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-c")
            repeat(MAX_VOTE_ATTEMPTS) {
                env.answer(500, "{}")
                env.time.advance(10_000)
            }
            assertEquals(MAX_VOTE_ATTEMPTS, env.endpoint.requests.size)
            assertEquals(listOf(250L, 500, 1000, 2000), env.time.scheduler.history)
            assertEquals(VoteStatus.Failed("option-c"), env.flow.status)
            assertEquals("Could not send vote", voteStatusText(env.flow.status))
        }

    @Test
    fun `R-03 after failing, the same option retries with the same key and another option is refused`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-c")
            repeat(MAX_VOTE_ATTEMPTS) {
                env.networkError()
                env.time.advance(10_000)
            }
            assertFalse(env.vote("option-a"))
            assertTrue(env.vote("option-c"))
            assertEquals(
                "key-1",
                env.endpoint
                    .last()
                    .request.idempotencyKey,
            )
            assertEquals(
                "option-c",
                env.endpoint
                    .last()
                    .request.optionId,
            )
        }

    @Test
    fun `R-03 never sends a second vote for another option while sending or once voted`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-a")
            assertFalse(env.vote("option-b"))
            assertFalse(env.vote("option-a"))
            env.answer(201, accepted("option-a"))
            assertFalse(env.vote("option-b"))
            assertEquals(1, env.endpoint.requests.size)
        }

    @Test
    fun `R-03 409 already_voted shows the option they voted for`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-b")
            env.answer(409, """{"error":"already_voted","option_id":"option-a"}""")
            assertEquals(VoteStatus.AlreadyVoted("option-a"), env.flow.status)
            assertEquals("Already voted: Lumen Bay", voteStatusText(env.flow.status) { if (it == "option-a") "Lumen Bay" else it })
            assertFalse(env.vote("option-c"))
        }

    @Test
    fun `R-13 409 poll_closed is final and not counted`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-b")
            env.answer(409, """{"error":"poll_closed"}""")
            assertEquals(VoteStatus.PollClosed("option-b"), env.flow.status)
            assertEquals("Poll closed: vote not counted", voteStatusText(env.flow.status))
            assertEquals(0, env.time.scheduler.pending)
            assertFalse(env.vote("option-b"))
        }

    @Test
    fun `R-01 409 poll_not_open (vote-service has not applied poll_open yet) is retried with the same key`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-b")
            env.answer(409, """{"error":"poll_not_open"}""")
            env.time.advance(250)
            assertEquals(2, env.endpoint.requests.size)
            assertEquals(
                "key-1",
                env.endpoint
                    .last()
                    .request.idempotencyKey,
            )
        }

    @Test
    fun `an answer that retrying cannot fix fails at once`() =
        runTest {
            val cases =
                listOf(
                    422 to """{"error":"unknown_option"}""",
                    400 to """{"error":"invalid body"}""",
                    404 to """{"error":"unknown_poll"}""",
                    409 to """{"error":"something_new"}""",
                    409 to "nope",
                    418 to "teapot",
                    302 to null,
                )
            for ((status, body) in cases) {
                val env = FlowEnv(this)
                env.vote("option-b")
                env.answer(status, body)
                assertEquals(VoteStatus.Failed("option-b"), env.flow.status, "$status $body")
                assertEquals(0, env.time.scheduler.pending)
            }
        }

    @Test
    fun `a 409 already_voted with no option id still reads well, and idle is empty`() {
        assertEquals("Already voted", voteStatusText(VoteStatus.AlreadyVoted(null)))
        assertEquals("", voteStatusText(VoteStatus.Idle))
    }

    @Test
    fun `R-06 the kill switch refuses new votes and cancels a scheduled retry`() =
        runTest {
            val env = FlowEnv(this)
            env.flow.setEnabled(false)
            assertFalse(env.vote("option-a"))
            env.flow.setEnabled(true)
            env.vote("option-a")
            env.networkError()
            assertEquals(1, env.time.scheduler.pending)
            env.flow.setEnabled(false)
            assertEquals(0, env.time.scheduler.pending)
            assertEquals(VoteStatus.Failed("option-a"), env.flow.status)
            env.flow.setEnabled(false) // no-op
            env.time.advance(10_000)
            assertEquals(1, env.endpoint.requests.size)
        }

    @Test
    fun `R-06 a retryable answer that arrives after the kill switch fails instead of retrying`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-a")
            env.flow.setEnabled(false) // nothing scheduled yet: status stays sending
            assertEquals(VoteStatus.Sending("option-a", 1), env.flow.status)
            env.networkError()
            assertEquals(VoteStatus.Failed("option-a"), env.flow.status)
            assertEquals(0, env.time.scheduler.pending)
        }

    @Test
    fun `R-13 a response that arrives after the kill switch still sets the outcome (the server decides)`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-a")
            env.flow.setEnabled(false)
            env.answer(201, accepted("option-a"))
            assertEquals(VoteStatus.Voted("option-a"), env.flow.status)
        }

    @Test
    fun `dispose cancels a scheduled retry and refuses new votes`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-a")
            env.networkError()
            assertEquals(1, env.time.scheduler.pending)
            env.flow.dispose()
            assertEquals(0, env.time.scheduler.pending)
            assertFalse(env.vote("option-a"))
        }

    @Test
    fun `dispose ignores the answer to a request still in flight`() =
        runTest {
            val env = FlowEnv(this)
            env.vote("option-a")
            env.flow.dispose()
            val seen = env.statuses.size
            env.answer(201, accepted("option-a"))
            assertEquals(seen, env.statuses.size)
            assertEquals(VoteStatus.Sending("option-a", 1), env.flow.status)
        }
}
