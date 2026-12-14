package org.matchday.live.testkit

import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class NetSwitchAndTimelineTest {
    private val state =
        """[{"name":"live-sim","up":false,"open":0,"accepted":3,"refused":1},""" +
            """{"name":"vote-service","up":false,"open":0,"accepted":2,"refused":0}]"""

    @Test
    fun `down, up and state call the control server and read both proxies`() {
        FakeServer { 200 to state }.use { server ->
            val net = NetSwitchClient(server.url)
            assertEquals(
                listOf(ProxyState("live-sim", false, 0, 3, 1), ProxyState("vote-service", false, 0, 2, 0)),
                net.down(),
            )
            net.up()
            net.state()
            assertEquals(listOf("POST /down", "POST /up", "GET /state"), server.seen.map { "${it.method} ${it.path}" })
        }
    }

    @Test
    fun `a control server that answers an error fails the call`() {
        FakeServer { 404 to """{"error":"not found"}""" }.use { server ->
            assertFailsWith<IllegalStateException> { NetSwitchClient(server.url).down() }
        }
    }

    @Test
    fun `the timeline turns absolute step times into advance deltas and never goes back`() {
        val timeline = VirtualTimeline()
        assertEquals(0, timeline.deltaTo(0))
        assertEquals(2000, timeline.deltaTo(2000))
        assertEquals(28000, timeline.deltaTo(30000))
        assertEquals(30000, timeline.now)
        val error = assertFailsWith<IllegalArgumentException> { timeline.deltaTo(100) }
        assertEquals("cannot advance to t+100ms: the virtual clock is already at t+30000ms", error.message)
    }

    @Test
    fun `a timeline can start late (a member who joins mid-match)`() {
        val timeline = VirtualTimeline(startMs = 2_730_000)
        assertEquals(30_000, timeline.deltaTo(2_760_000))
    }
}
