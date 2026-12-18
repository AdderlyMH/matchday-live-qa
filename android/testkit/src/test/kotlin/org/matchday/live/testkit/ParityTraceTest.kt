package org.matchday.live.testkit

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

private const val LIVE = "http://10.0.2.2:5000"
private const val VOTE = "http://10.0.2.2:5100"

class ParityTraceTest {
    private val normaliser = RequestNormaliser(LIVE, VOTE, run = 1_797_000_000_123)

    @Test
    fun `R-07 requests are named by service, with sorted query, kept headers and a parsed body`() {
        val vote =
            normaliser.request(
                "POST",
                "$VOTE/polls/poll-1/votes?b=2&a=1",
                mapOf("Idempotency-Key" to "member-a.poll-1.k9", "Content-Type" to "application/json", "User-Agent" to "okhttp"),
                """{"member_id":"member-a","option_id":"option-b"}""",
            )!!
        assertEquals("/vote/polls/poll-1/votes", vote.path)
        assertEquals(listOf("a", "b"), vote.query.keys.toList())
        assertEquals(mapOf("content-type" to "application/json", "idempotency-key" to "<key-1>"), vote.headers)
        assertEquals(
            "option-b",
            vote.body.jsonObject["option_id"]!!
                .jsonPrimitive.content,
        )
        assertEquals("/live-sim/polls", normaliser.request("GET", "$LIVE/polls", emptyMap(), null)!!.path)
        assertEquals(JsonNull, normaliser.request("GET", "$LIVE/polls", emptyMap(), "")!!.body)
        assertEquals(JsonPrimitive("not json"), normaliser.request("POST", "$LIVE/x", emptyMap(), "not json")!!.body)
    }

    @Test
    fun `R-07 the periodic time read and other hosts are left out`() {
        assertNull(normaliser.request("GET", "$LIVE/time", emptyMap(), null))
        assertNull(normaliser.request("GET", "http://example.invalid:9/polls", emptyMap(), null))
    }

    @Test
    fun `R-03 a retry with the same Idempotency-Key keeps its number, a new key gets the next`() {
        val n = RequestNormaliser(LIVE, VOTE, run = 1)
        val key = { value: String -> n.request("POST", "$VOTE/polls/poll-1/votes", mapOf("idempotency-key" to value), "{}")!!.headers["idempotency-key"] }
        assertEquals("<key-1>", key("k-a"))
        assertEquals("<key-1>", key("k-a"))
        assertEquals("<key-2>", key("k-b"))
    }

    @Test
    fun `R-02 a WebSocket keeps its path and since, and the session's run becomes a placeholder`() {
        assertEquals(TraceConnection("/live-sim/live", null, null), normaliser.connection("ws://10.0.2.2:5000/live"))
        assertEquals(
            TraceConnection("/live-sim/live", "4", "<run>"),
            normaliser.connection("ws://10.0.2.2:5000/live?since=4&run=1797000000123"),
        )
        assertEquals(TraceConnection("/vote/live", "2", "<other-run>"), normaliser.connection("ws://10.0.2.2:5100/live?since=2&run=7"))
        assertNull(normaliser.connection("ws://example.invalid:1/live"))
    }

    @Test
    fun `invariants are counted by code, announcements and focus paths collapse repeats`() {
        assertEquals(
            mapOf("I1" to 2, "I2" to 0, "I3" to 1, "I4" to 0),
            countInvariants(listOf("frame 3: I1 both", "frame 4: I1 both", "frame 9: I3 feed-item--evt-0001 appears 2 times")),
        )
        assertEquals(listOf("Poll open: Q"), newAnnouncements("", listOf("", "Poll open: Q", "Poll open: Q")))
        assertEquals(emptyList(), newAnnouncements("Poll open: Q", listOf("Poll open: Q")))
        assertEquals(listOf("a", "b", "a"), collapseRepeats(listOf("a", "a", "b", "a")))
    }

    @Test
    fun `R-07 a trace is format 1 JSON named scenario, variant and overlay`() {
        val step =
            TraceStep(
                index = 0,
                label = "launch",
                overlayVersion = "2",
                order = listOf("app-root", "ad-overlay"),
                elements = mapOf("ad-overlay" to TraceElement("node", "app-root>node", true, "Ad", mapOf("liveRegion" to "polite"))),
                focus = "feed-list",
                focusPath = listOf("feed-list"),
                announcer = "",
                announced = emptyList(),
                invariants = countInvariants(emptyList()),
                requests =
                    sortRequests(
                        listOf(
                            normaliser.request("GET", "$VOTE/polls/poll-1", emptyMap(), null)!!,
                            normaliser.request("GET", "$LIVE/polls", emptyMap(), null)!!,
                        ),
                    ),
                connections = listOf(TraceConnection("/live-sim/live", null, null)),
            )
        val trace = Trace("android", "VOTE-003", "a", "v2", "VOTE_003_pollOpensExactlyAsAdBreakEnds__a__overlay_v2", listOf(step))
        assertEquals("VOTE-003-a.v2.json", trace.fileName)
        assertEquals("PARITY-001.v1.json", trace.copy(scenario = "PARITY-001", variant = null, overlay = "v1").fileName)
        val json = Json.parseToJsonElement(trace.toJson()).jsonObject
        assertEquals(1, json["format"]!!.jsonPrimitive.content.toInt())
        val first = json["steps"]!!.jsonArray[0].jsonObject
        assertEquals(listOf("/live-sim/polls", "/vote/polls/poll-1"), first["requests"]!!.jsonArray.map { it.jsonObject["path"]!!.jsonPrimitive.content })
        assertEquals(setOf("I1", "I2", "I3", "I4"), first["invariants"]!!.jsonObject.keys)
        assertEquals(
            "app-root>node",
            first["elements"]!!
                .jsonObject["ad-overlay"]!!
                .jsonObject["path"]!!
                .jsonPrimitive.content,
        )
    }
}
