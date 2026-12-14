package org.matchday.live.core

import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.matchday.live.core.support.FakeTransport
import org.matchday.live.core.support.VirtualTime
import org.matchday.live.core.support.VoteMsg
import kotlin.test.assertEquals
import kotlin.test.assertSame
import kotlin.test.assertTrue

private const val VOTE_URL = "ws://vote.test:4100/live"

private class VoteEnv(
    scope: TestScope,
) {
    val time = VirtualTime(scope)
    val transport = FakeTransport()
    val tallies = mutableListOf<TallyState>()
    val statuses = mutableListOf<ConnectionStatus>()
    val client = VoteClient(VOTE_URL, transport, time.scheduler, { tallies += it }, { statuses += it })
}

private fun parsed(text: String): VoteMessage = parseVoteMessage(text) ?: error("fixture does not parse: $text")

class VoteClientTest {
    private val openPoll = VoteMsg.tallyJson()
    private val base = reduceTallies(emptyMap(), parsed(VoteMsg.tallySnapshot(openPoll)))

    @Test
    fun `tally_snapshot replaces everything held`() {
        assertEquals(mapOf("poll-1" to PollTally("poll-1", "open", mapOf("option-a" to 1), 1, 1)), base)
        assertEquals(emptyMap(), reduceTallies(base, parsed(VoteMsg.tallySnapshot())))
    }

    @Test
    fun `R-04 a tally with a lower version than held is dropped and equal or higher is applied`() {
        val newer = reduceTallies(base, parsed(VoteMsg.tally("poll-1", mapOf("option-a" to 3), 3)))
        assertEquals(PollTally("poll-1", "open", mapOf("option-a" to 3), 3, 3), newer["poll-1"])
        assertSame(newer, reduceTallies(newer, parsed(VoteMsg.tally("poll-1", mapOf("option-a" to 2), 2))))
        assertEquals(3, reduceTallies(newer, parsed(VoteMsg.tally("poll-1", mapOf("option-a" to 3), 3)))["poll-1"]?.version)
    }

    @Test
    fun `a tally for a poll not held yet is added`() {
        assertEquals(
            PollTally("poll-2", null, mapOf("x" to 1), 1, 1),
            reduceTallies(emptyMap(), parsed(VoteMsg.tally("poll-2", mapOf("x" to 1), 1)))["poll-2"],
        )
    }

    @Test
    fun `R-04 poll_state moves forward only - a late open does not reopen a closed poll`() {
        val closed = reduceTallies(base, parsed(VoteMsg.pollState("poll-1", "closed", 1)))
        assertEquals("closed", closed["poll-1"]?.state)
        assertSame(closed, reduceTallies(closed, parsed(VoteMsg.pollState("poll-1", "open", 1))))
        assertEquals(
            PollTally("poll-3", "open", emptyMap(), 0, 0),
            reduceTallies(emptyMap(), parsed(VoteMsg.pollState("poll-3", "open", 0)))["poll-3"],
        )
        val bumped = reduceTallies(base, parsed(VoteMsg.pollState("poll-1", "closed", 7)))
        assertEquals(PollTally("poll-1", "closed", mapOf("option-a" to 1), 1, 7), bumped["poll-1"])
    }

    @Test
    fun `R-08 an unknown poll state value is kept as is`() {
        val odd = reduceTallies(base, parsed(VoteMsg.pollState("poll-1", "paused", 1)))
        assertEquals("paused", odd["poll-1"]?.state)
    }

    @Test
    fun `connects, reports tallies from each message, and the status`() =
        runTest {
            val env = VoteEnv(this)
            env.client.start()
            val socket = env.transport.last()
            assertEquals(VOTE_URL, socket.url)
            socket.send(VoteMsg.tallySnapshot(openPoll))
            socket.send(VoteMsg.tally("poll-1", mapOf("option-a" to 2), 2))
            assertEquals(listOf(1L, 2L), env.tallies.map { it["poll-1"]?.version })
            assertEquals(listOf(ConnectionStatus.CONNECTING, ConnectionStatus.CONNECTED), env.statuses)
            env.client.start() // a second start does nothing
            assertEquals(1, env.transport.sockets.size)
        }

    @Test
    fun `R-08 unknown messages and garbage are ignored`() =
        runTest {
            val env = VoteEnv(this)
            env.client.start()
            val socket = env.transport.last()
            socket.send(VoteMsg.tallySnapshot(openPoll))
            socket.send("""{"type":"leaderboard"}""")
            socket.send("][")
            assertEquals(1, env.tallies.size)
        }

    @Test
    fun `R-04 a lower-version tally is not reported again`() =
        runTest {
            val env = VoteEnv(this)
            env.client.start()
            val socket = env.transport.last()
            socket.send(VoteMsg.tallySnapshot(VoteMsg.tallyJson(version = 5)))
            socket.send(VoteMsg.tally("poll-1", mapOf("option-a" to 1), 4))
            assertEquals(1, env.tallies.size)
        }

    @Test
    fun `R-02 close 4001 (new run) reconnects at once and the new tally_snapshot replaces versions`() =
        runTest {
            val env = VoteEnv(this)
            env.client.start()
            val socket = env.transport.last()
            socket.send(VoteMsg.tallySnapshot(VoteMsg.tallyJson(version = 9)))
            socket.drop(LiveClient.CLOSE_NEW_RUN)
            assertEquals(listOf(0L), env.time.scheduler.delays)
            env.time.run()
            val next = env.transport.last()
            assertEquals(2, env.transport.sockets.size)
            next.send(VoteMsg.tallySnapshot())
            next.send(VoteMsg.tally("poll-1", mapOf("option-b" to 1), 1))
            assertEquals(PollTally("poll-1", null, mapOf("option-b" to 1), 1, 1), env.tallies.last()["poll-1"])
        }

    @Test
    fun `R-03 other closes reconnect with backoff and show reconnecting until a message arrives`() =
        runTest {
            val env = VoteEnv(this)
            env.client.start()
            env.transport.last().send(VoteMsg.tallySnapshot())
            env.transport.last().drop(1006)
            assertEquals(ConnectionStatus.RECONNECTING, env.statuses.last())
            assertEquals(listOf(250L), env.time.scheduler.delays)
            env.time.advance(250)
            env.transport.last().drop(1006)
            assertEquals(listOf(500L), env.time.scheduler.delays)
            env.time.advance(500)
            env.transport.last().send(VoteMsg.tallySnapshot())
            assertEquals(ConnectionStatus.CONNECTED, env.statuses.last())
            assertEquals(3, env.transport.sockets.size)
        }

    @Test
    fun `stop closes and never reconnects`() =
        runTest {
            val env = VoteEnv(this)
            env.client.start()
            val socket = env.transport.last()
            env.client.stop()
            assertTrue(socket.closedByClient)
            env.time.advance(10_000)
            assertEquals(1, env.transport.sockets.size)
        }
}
