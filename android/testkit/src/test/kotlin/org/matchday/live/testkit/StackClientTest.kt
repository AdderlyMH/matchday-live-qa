package org.matchday.live.testkit

import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class StackClientTest {
    private fun stack(route: (Seen) -> Pair<Int, String>): Pair<FakeServer, StackClient> {
        val server = FakeServer(route)
        return server to StackClient(liveSimUrl = server.url, voteUrl = server.url + "/vote")
    }

    @Test
    fun `load posts the scenario and returns the new run`() {
        val (server, client) = stack { 200 to """{"snapshot":{"run":7,"last_seq":0}}""" }
        server.use {
            assertEquals(7, client.load("vote-003-poll-on-ad-break-end"))
            assertEquals(Seen("POST", "/control/load", """{"scenario":"vote-003-poll-on-ad-break-end"}"""), server.seen.single())
        }
    }

    @Test
    fun `R-07 load with flags sets them at load, so a parity run needs no flag_change`() {
        val (server, client) = stack { 200 to """{"snapshot":{"run":8,"last_seq":0}}""" }
        server.use {
            assertEquals(8, client.load("vote-003-poll-on-ad-break-end", mapOf("overlay.v2" to true)))
            assertEquals(
                Seen("POST", "/control/load", """{"scenario":"vote-003-poll-on-ad-break-end","flags":{"overlay.v2":true}}"""),
                server.seen.single(),
            )
        }
    }

    @Test
    fun `R-07 setFlag returns the seq of the flag_change live-sim emitted`() {
        val (server, client) = stack { 200 to """{"event":{"id":"evt-0003","seq":3,"at":5000,"type":"flag_change","payload":{}}}""" }
        server.use { assertEquals(3, client.setFlag("polls.enabled", false)) }
    }

    @Test
    fun `R-07 tallyVersion reads the poll's tally version from vote-service`() {
        val (server, client) = stack { 200 to """{"id":"poll-1","state":"open","counts":{},"total":0,"version":4}""" }
        server.use {
            assertEquals(4, client.tallyVersion("poll-1"))
            assertEquals(Seen("GET", "/vote/polls/poll-1", ""), server.seen.single())
        }
    }

    @Test
    fun `R-02 load returns a wall-clock run id beyond 32 bits exactly, and waitForSeq sends it back`() {
        // live-sim's run ids are wall-clock ms (docs/adr/0014): 13 digits.
        val (server, client) =
            stack { seen ->
                if (seen.path == "/control/load") {
                    200 to """{"snapshot":{"run":1797000005000,"last_seq":0}}"""
                } else {
                    200 to """{"applied_seq":0,"run":1797000005000}"""
                }
            }
        server.use {
            val run = client.load("vote-003-poll-on-ad-break-end")
            assertEquals(1_797_000_005_000L, run)
            client.waitForSeq(0, minRun = run)
            assertEquals("""{"seq":0,"min_run":1797000005000,"timeout_ms":10000}""", server.seen.last().body)
        }
    }

    @Test
    fun `advance sends the delta and the arrival and returns the emitted events`() {
        val (server, client) =
            stack {
                200 to
                    """{"virtual_ms":0,"emitted":[{"id":"evt-0001","seq":1,"at":0,"type":"ad_break_end","payload":{}},""" +
                    """{"id":"evt-0002","seq":2,"at":0,"type":"poll_open","payload":{"poll_id":"poll-1"}}]}"""
            }
        server.use {
            val emitted = client.advance(0, Arrival.REVERSED_WITHIN_TICK)
            assertEquals(listOf(Emitted("evt-0001", 1, "ad_break_end"), Emitted("evt-0002", 2, "poll_open")), emitted)
            assertEquals("""{"ms":0,"arrival":"reversed_within_tick"}""", server.seen.single().body)
            client.advance(30000)
            assertEquals("""{"ms":30000,"arrival":"as_emitted"}""", server.seen.last().body)
        }
    }

    @Test
    fun `waitForSeq waits server side with min_run and a bounded timeout`() {
        val (server, client) = stack { 200 to """{"applied_seq":2,"run":3}""" }
        server.use {
            assertEquals(2, client.waitForSeq(2, minRun = 3))
            assertEquals(Seen("POST", "/vote/control/wait-for-seq", """{"seq":2,"min_run":3,"timeout_ms":10000}"""), server.seen.single())
        }
    }

    @Test
    fun `injections, flags and fail-next go to the right control routes`() {
        val (server, client) = stack { 200 to """{"event":{"id":"evt-0002","seq":2,"at":0,"type":"goal","payload":{}}}""" }
        server.use {
            client.injectDisconnect()
            client.injectDuplicate("evt-0002")
            client.setFlag("polls.enabled", false)
            client.failNext(1, FailMode.DROP_RESPONSE_AFTER_COMMIT)
            assertEquals(
                listOf(
                    Seen("POST", "/control/inject/disconnect", ""),
                    Seen("POST", "/control/inject/duplicate", """{"event_id":"evt-0002"}"""),
                    Seen("PUT", "/control/flags/polls.enabled", """{"enabled":false}"""),
                    Seen("POST", "/vote/control/fail-next", """{"count":1,"mode":"drop_response_after_commit"}"""),
                ),
                server.seen,
            )
        }
    }

    @Test
    fun `votes and polls are read from vote-service`() {
        val (server, client) =
            stack { seen ->
                if (seen.path.endsWith("/votes")) {
                    200 to
                        """{"votes":[{"vote_id":"v1","idempotency_key":"k1","poll_id":"poll-1","member_id":"member-a",""" +
                        """"option_id":"option-b","accepted_at_seq":2,"extra":1}]}"""
                } else {
                    200 to """{"id":"poll-1","state":"closed","counts":{"option-a":0,"option-b":1},"total":1,"version":1}"""
                }
            }
        server.use {
            assertEquals(listOf(Vote("v1", "k1", "poll-1", "member-a", "option-b")), client.votes())
            assertEquals(PollTotals("closed", mapOf("option-a" to 0, "option-b" to 1), 1), client.poll("poll-1"))
            assertEquals(listOf("/vote/control/votes", "/vote/polls/poll-1"), server.seen.map { it.path })
        }
    }

    @Test
    fun `an error answer throws with the status and body, and every call is logged`() {
        val (server, client) = stack { 404 to """{"error":"unknown scenario"}""" }
        server.use {
            val error = assertFailsWith<IllegalStateException> { client.load("nope") }
            assertEquals("""POST ${server.url}/control/load: HTTP 404 {"error":"unknown scenario"}""", error.message)
            val call = client.calls().single()
            assertEquals(404, call.status)
            assertEquals("""{"scenario":"nope"}""", call.body)
            assertTrue(call.render().contains("POST ${server.url}/control/load"))
        }
    }

    @Test
    fun `the call log keeps the last 50 calls and a network error is logged too`() {
        val (server, client) = stack { 200 to """{"applied_seq":0,"run":1}""" }
        server.use { repeat(55) { client.waitForSeq(0, 1) } }
        assertEquals(StackClient.CALL_LOG_SIZE, client.calls().size)
        assertFailsWith<java.io.IOException> { client.waitForSeq(0, 1) } // the server is closed now
        assertTrue(
            client
                .calls()
                .last()
                .response
                .startsWith("network error"),
        )
    }
}
