package org.matchday.live.core

import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.matchday.live.core.support.FakeHttp
import org.matchday.live.core.support.POLL_1
import org.matchday.live.core.support.VirtualTime
import java.io.IOException
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

private val SETTINGS = MatchSettings("member-a", "http://sim.test:4000", "http://vote.test:4100")

class MatchApiTest {
    @Test
    fun `R-01 getPolls reads live-sim polls`() =
        runTest {
            val http = FakeHttp()
            assertEquals(listOf(POLL_1), MatchApi(SETTINGS, http).getPolls())
            assertEquals("GET", http.requests[0].method)
            assertEquals("http://sim.test:4000/polls", http.requests[0].url)
        }

    @Test
    fun `getPolls fails on a non-2xx answer or a body it cannot read`() =
        runTest {
            val http = FakeHttp(pollsStatus = 503)
            assertEquals("GET /polls: 503", assertFailsWith<IOException> { MatchApi(SETTINGS, http).getPolls() }.message)
            val odd = FakeHttp(pollsBody = "\"nope\"")
            assertEquals("GET /polls: unreadable body", assertFailsWith<IOException> { MatchApi(SETTINGS, odd).getPolls() }.message)
            val low = FakeHttp(pollsStatus = 199)
            assertFailsWith<IOException> { MatchApi(SETTINGS, low).getPolls() }
        }

    @Test
    fun `R-05 getTime reads live-sim time and fails on a bad answer`() =
        runTest {
            val http = FakeHttp(timeBody = """{"virtual_ms":42,"running":true,"mode":"realtime"}""")
            assertEquals(TimeResponse(42, true, "realtime"), MatchApi(SETTINGS, http).getTime())
            http.timeBody = "{}"
            assertEquals("GET /time: unreadable body", assertFailsWith<IOException> { MatchApi(SETTINGS, http).getTime() }.message)
        }

    @Test
    fun `R-03 a vote posts member and option as JSON with the Idempotency-Key, and returns any answer`() =
        runTest {
            val time = VirtualTime(this)
            val http = FakeHttp()
            val api = MatchApi(SETTINGS, http)
            var answer: VoteResponse? = null
            time.scheduler.launch { answer = api.send(VoteRequest("poll 1", "member-\"a\"", "option-b", "key-1")) }
            time.run()
            val request = http.lastVote().request
            assertEquals("POST", request.method)
            assertEquals("http://vote.test:4100/polls/poll%201/votes", request.url)
            assertEquals(mapOf("content-type" to "application/json", "Idempotency-Key" to "key-1"), request.headers)
            assertEquals("""{"member_id":"member-\"a\"","option_id":"option-b"}""", request.body)
            http.lastVote().respond(409, """{"error":"poll_closed"}""")
            time.run()
            assertEquals(VoteResponse(409, """{"error":"poll_closed"}"""), answer)
        }

    @Test
    fun `R-03 the Idempotency-Key is member, poll and 128 random bits in hex, visible ASCII, at most 200 chars`() {
        var fill = 0
        val make = createKeyMaker("member-a") { bytes -> bytes.indices.forEach { bytes[it] = (fill++).toByte() } }
        assertEquals("member-a.poll-1.000102030405060708090a0b0c0d0e0f", make("poll-1"))
        assertEquals("member-a.poll-1.101112131415161718191a1b1c1d1e1f", make("poll-1"))
        val odd = createKeyMaker("m é") { it.fill(-1) }("p".repeat(300))
        assertTrue(odd.length <= 200)
        assertTrue(odd.all { it.code in 0x21..0x7e })
        assertTrue(odd.startsWith("m__.ppp"))
        assertTrue(odd.endsWith(".ffffffffffffffffffffffffffffffff"))
    }

    @Test
    fun `WebSocket URLs come from the http bases, wss for https`() {
        assertEquals("ws://10.0.2.2:4000/live", toWebSocketUrl("http://10.0.2.2:4000", "/live"))
        assertEquals("wss://sim.example.test/live", toWebSocketUrl("https://sim.example.test/", "/live"))
        assertEquals("ws://already/live", toWebSocketUrl("ws://already", "/live"))
    }

    @Test
    fun `backoff is 250 ms doubling, capped at 5 s`() {
        assertEquals(listOf(250L, 500, 1000, 2000, 4000, 5000, 5000), (0..6).map { backoffDelay(it) })
        assertEquals(BACKOFF_MAX_MS, backoffDelay(100))
    }

    @Test
    fun `CoroutineScheduler runs timers on virtual time, frames when painted, and cancels both`() =
        runTest {
            val time = VirtualTime(this)
            val ran = mutableListOf<String>()
            time.scheduler.schedule(100) { ran += "timer" }
            time.scheduler.schedule(100) { ran += "cancelled" }.cancel()
            time.scheduler.frame { ran += "frame" }
            time.scheduler.frame { ran += "cancelled frame" }.cancel()
            time.scheduler.launch { ran += "launched" }.cancel()
            time.advance(99)
            assertEquals(emptyList(), ran)
            time.advance(1)
            assertEquals(listOf("timer"), ran)
            time.paint()
            assertEquals(listOf("timer", "frame"), ran)
        }
}
