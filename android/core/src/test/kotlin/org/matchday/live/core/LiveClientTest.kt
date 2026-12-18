package org.matchday.live.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.matchday.live.core.support.AD_BREAK_END
import org.matchday.live.core.support.FakeSocket
import org.matchday.live.core.support.FakeTransport
import org.matchday.live.core.support.Msg
import org.matchday.live.core.support.POLL_OPEN
import org.matchday.live.core.support.VirtualTime
import org.matchday.live.core.support.goal
import org.matchday.live.core.support.snapshot
import org.matchday.live.core.support.snapshotJson
import java.io.IOException
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private const val URL_BASE = "ws://sim.test:4000/live"

/** A LiveClient over a fake transport on virtual time. */
private class LiveEnv(
    scope: TestScope,
    prepare: (suspend () -> Unit)? = {},
) {
    val time = VirtualTime(scope)
    val transport = FakeTransport()
    val batches = mutableListOf<LiveBatch>()
    val statuses = mutableListOf<ConnectionStatus>()
    var prepareCalls = 0
    val client =
        LiveClient(
            url = URL_BASE,
            transport = transport,
            scheduler = time.scheduler,
            onBatch = { batches += it },
            onStatus = { statuses += it },
            prepare =
                prepare?.let { p ->
                    {
                        prepareCalls += 1
                        p()
                    }
                },
        )
    val sockets get() = transport.sockets

    /** Starts the client and lets prepare run, so the first socket exists. */
    fun start(): FakeSocket {
        client.start()
        time.run()
        return transport.last()
    }

    /** Starts and answers the first socket with a snapshot, then forgets that batch. */
    fun connected(
        lastSeq: Long = 0,
        run: Long = 1,
    ): FakeSocket {
        val socket = start()
        socket.send(Msg.snapshot(snapshotJson(lastSeq = lastSeq, run = run)))
        time.paint()
        batches.clear()
        return socket
    }

    fun seqs() = batches.map { b -> b.events.map { it.seq } }
}

class LiveClientTest {
    // ------------------------------------------------------------ first connection

    @Test
    fun `R-02 connected is reported with the snapshot batch, not when the message arrives`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.start()
            socket.send(Msg.snapshot())
            assertEquals(listOf(ConnectionStatus.CONNECTING), env.statuses)
            env.time.paint()
            assertEquals(listOf(LiveBatch(SnapshotUpdate(snapshot(), false), emptyList(), true)), env.batches)
            assertEquals(listOf(ConnectionStatus.CONNECTING, ConnectionStatus.CONNECTED), env.statuses)
        }

    @Test
    fun `R-03 a drop before the snapshot batch is delivered does not report connected`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.start()
            socket.send(Msg.snapshot())
            socket.drop(1006)
            env.time.paint()
            assertEquals(false, env.batches.single().connected)
            assertEquals(listOf(ConnectionStatus.CONNECTING), env.statuses)
        }

    @Test
    fun `R-02 connects without since after prepare (poll configs) and applies the snapshot`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.start()
            assertEquals(1, env.prepareCalls)
            assertEquals(URL_BASE, socket.url)
            socket.send(Msg.snapshot(snapshotJson(lastSeq = 4)))
            assertEquals(emptyList(), env.batches) // nothing until the next frame
            env.time.paint()
            assertEquals(listOf(LiveBatch(SnapshotUpdate(snapshot(snapshotJson(lastSeq = 4)), false), emptyList(), true)), env.batches)
            assertEquals(4, env.client.appliedSeq)
            assertEquals(1, env.client.run)
        }

    @Test
    fun `R-08 unknown messages, garbage and events before the first message are ignored`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.start()
            socket.send(Msg.event(AD_BREAK_END))
            socket.send("{not json")
            socket.send("""{"type":"heartbeat"}""")
            socket.send(Msg.snapshot())
            socket.send("""{"type":"event","event":{"nonsense":true}}""")
            env.time.paint()
            assertEquals(1, env.batches.size)
            assertEquals(emptyList(), env.batches[0].events)
        }

    @Test
    fun `without prepare the first socket opens at once`() =
        runTest {
            val env = LiveEnv(this, prepare = null)
            env.client.start()
            assertEquals(URL_BASE, env.transport.last().url)
            env.client.start() // a second start does nothing
            assertEquals(1, env.sockets.size)
        }

    // ------------------------------------------------------------ ordering (R-01, R-04)

    @Test
    fun `R-04 duplicates at or below the applied seq are dropped and do not open a gap`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(AD_BREAK_END))
            socket.send(Msg.event(AD_BREAK_END))
            socket.send(Msg.event(POLL_OPEN))
            env.time.paint()
            socket.send(Msg.event(POLL_OPEN))
            env.time.paint()
            assertEquals(listOf(listOf(1L, 2L)), env.seqs())
            // A duplicate is not a gap: no gap timer, so no needless forced reconnect.
            assertEquals(0, env.time.scheduler.pending)
            env.time.advance(2000)
            assertFalse(socket.closedByClient)
        }

    @Test
    fun `R-04 a duplicate of an event still waiting in the buffer is dropped`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(goal(3, "home")))
            socket.send(Msg.event(goal(3, "home")))
            socket.send(Msg.event(AD_BREAK_END))
            socket.send(Msg.event(POLL_OPEN))
            env.time.paint()
            assertEquals(listOf(listOf(1L, 2L, 3L)), env.seqs())
        }

    @Test
    fun `R-01 R-04 events arriving out of order are applied in seq order, in one batch`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(POLL_OPEN)) // seq 2 first: buffered
            assertEquals(0, env.time.pendingFrames)
            socket.send(Msg.event(AD_BREAK_END)) // seq 1 fills the gap
            env.time.paint()
            assertEquals(listOf(listOf(1L, 2L)), env.seqs())
        }

    @Test
    fun `R-01 a burst of messages is delivered as one batch in one frame`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(AD_BREAK_END))
            socket.send(Msg.event(POLL_OPEN))
            socket.send(Msg.event(goal(3, "home")))
            assertEquals(1, env.time.pendingFrames)
            assertEquals(1, env.time.paint())
            assertEquals(listOf(listOf(1L, 2L, 3L)), env.seqs())
        }

    @Test
    fun `R-04 a gap that is filled in time cancels the gap timer`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(goal(3, "home")))
            assertEquals(listOf(2000L), env.time.scheduler.delays)
            socket.send(Msg.event(POLL_OPEN))
            assertEquals(1, env.time.scheduler.pending)
            socket.send(Msg.event(AD_BREAK_END))
            assertEquals(0, env.time.scheduler.pending)
        }

    @Test
    fun `R-04 a gap open for 2000 ms forces a reconnect with since, and the replay fills it`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(AD_BREAK_END))
            socket.send(Msg.event(goal(3, "home"))) // seq 2 is missing
            env.time.paint()
            assertEquals(listOf(listOf(1L)), env.seqs())
            env.time.advance(1999) // the rule is 2000 ms, written out: a changed constant must fail this test
            assertEquals(1, env.sockets.size)
            env.time.advance(1)
            assertTrue(socket.closedByClient)
            val resumed = env.transport.last()
            assertEquals(2, env.sockets.size)
            assertEquals(mapOf("since" to "1", "run" to "1"), resumed.query)
            assertEquals(ConnectionStatus.CONNECTED, env.statuses.last()) // a deliberate reconnect does not show the banner
            resumed.send(Msg.resumed(1))
            resumed.send(Msg.event(POLL_OPEN))
            resumed.send(Msg.event(goal(3, "home")))
            env.time.paint()
            assertEquals(listOf(listOf(1L), listOf(2L, 3L)), env.seqs())
        }

    // ------------------------------------------------------------ reconnect rules

    @Test
    fun `R-03 after a drop it reconnects with since and run and keeps state on resumed`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected(lastSeq = 0, run = 2)
            socket.send(Msg.event(AD_BREAK_END))
            socket.send(Msg.event(POLL_OPEN))
            env.time.paint()
            socket.drop(1006)
            assertEquals(ConnectionStatus.RECONNECTING, env.statuses.last())
            assertEquals(listOf(250L), env.time.scheduler.delays)
            env.time.advance(250)
            val next = env.transport.last()
            assertEquals(mapOf("since" to "2", "run" to "2"), next.query)
            assertEquals(1, env.prepareCalls) // only fresh connections fetch configs
            next.send(Msg.resumed(2, 2))
            next.send(Msg.event(goal(3, "away")))
            env.time.paint()
            assertEquals(LiveBatch(null, listOf(goal(3, "away"))), env.batches.last())
            assertEquals(ConnectionStatus.CONNECTED, env.statuses.last())
        }

    @Test
    fun `R-02 across a live-sim restart a wall-clock run id is sent back exactly and the reset snapshot replaces it`() =
        runTest {
            // live-sim's run ids are wall-clock ms (docs/adr/0014): 13 digits, beyond 32 bits.
            val env = LiveEnv(this)
            val socket = env.start()
            socket.send(Msg.snapshot(snapshotJson(lastSeq = 3)).replace("\"run\":1,", "\"run\":1797000000000,"))
            env.time.paint()
            assertEquals(ConnectionStatus.CONNECTED, env.statuses.last())
            socket.drop(1006) // the old live-sim process is gone
            env.time.advance(250)
            val next = env.transport.last()
            assertEquals(mapOf("since" to "3", "run" to "1797000000000"), next.query)
            next.send(Msg.snapshot(snapshotJson(lastSeq = 7), reset = true).replace("\"run\":1,", "\"run\":1797000005000,"))
            env.time.paint()
            assertEquals(
                true,
                env.batches
                    .last()
                    .snapshot
                    ?.reset,
            )
            assertEquals(1_797_000_005_000L, env.client.run)
        }

    @Test
    fun `R-03 events accepted but not painted when the socket drops are still applied, and since counts them`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(AD_BREAK_END))
            socket.drop(1006)
            env.time.advance(250)
            assertEquals("1", env.transport.last().query["since"])
            env.time.paint()
            assertEquals(listOf(listOf(1L)), env.seqs())
        }

    @Test
    fun `R-02 close code 4001 (new run) reconnects at once WITHOUT since, after fetching configs again`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected(lastSeq = 5)
            socket.drop(LiveClient.CLOSE_NEW_RUN)
            assertEquals(listOf(0L), env.time.scheduler.delays)
            assertEquals(ConnectionStatus.RECONNECTING, env.statuses.last())
            env.time.run()
            assertEquals(2, env.sockets.size)
            assertEquals(URL_BASE, env.transport.last().url)
            assertEquals(2, env.prepareCalls)
        }

    @Test
    fun `R-02 a snapshot drops events accepted earlier in the same frame`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(AD_BREAK_END)) // run 1, not painted yet
            socket.drop(LiveClient.CLOSE_NEW_RUN)
            env.time.run()
            val next = env.transport.last()
            next.send(Msg.snapshot(snapshotJson(run = 2)))
            next.send(Msg.event(AD_BREAK_END)) // seq 1 of run 2
            env.time.paint()
            assertEquals(1, env.batches.size)
            assertEquals(
                2,
                env.batches[0]
                    .snapshot
                    ?.snapshot
                    ?.run,
            )
            assertEquals(listOf(listOf(1L)), env.seqs())
        }

    @Test
    fun `R-02 a reset snapshot is passed on with reset set, and the applied seq restarts`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected(lastSeq = 3)
            socket.drop(1006)
            env.time.advance(250)
            env.transport.last().send(Msg.snapshot(snapshotJson(run = 2, lastSeq = 0), reset = true))
            env.time.paint()
            assertEquals(
                true,
                env.batches
                    .last()
                    .snapshot
                    ?.reset,
            )
            assertEquals(0, env.client.appliedSeq)
            assertEquals(2, env.client.run)
        }

    @Test
    fun `R-02 a resumed for another run is not trusted - it reconnects without since`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected(lastSeq = 3, run = 1)
            socket.drop(1006)
            env.time.advance(250)
            val next = env.transport.last()
            next.send(Msg.resumed(3, 9))
            assertTrue(next.closedByClient)
            env.time.run()
            assertEquals(3, env.sockets.size)
            assertEquals(URL_BASE, env.transport.last().url)
        }

    @Test
    fun `R-04 replayed events at or below since after a resume are dropped`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected(lastSeq = 2)
            socket.drop(1006)
            env.time.advance(250)
            val next = env.transport.last()
            next.send(Msg.resumed(2))
            next.send(Msg.event(POLL_OPEN))
            next.send(Msg.event(goal(3, "home")))
            env.time.paint()
            assertEquals(listOf(listOf(3L)), env.seqs())
        }

    @Test
    fun `backoff is 250 ms doubling up to 5 s while attempts fail and resets after a success`() =
        runTest {
            val env = LiveEnv(this)
            var socket = env.start()
            socket.send(Msg.snapshot())
            repeat(8) {
                socket.drop(1006)
                env.time.advance(10_000)
                socket = env.transport.last()
            }
            assertEquals(listOf(250L, 500, 1000, 2000, 4000, 5000, 5000, 5000), env.time.scheduler.history)
            socket.send(Msg.resumed(0))
            socket.drop(1006)
            assertEquals(
                250L,
                env.time.scheduler.history
                    .last(),
            )
        }

    @Test
    fun `a failed prepare (live-sim unreachable) counts as a failed attempt and is retried`() =
        runTest {
            var fail = true
            val env = LiveEnv(this, prepare = { if (fail) throw IOException("offline") })
            env.client.start()
            env.time.run()
            assertEquals(0, env.sockets.size)
            assertEquals(listOf(250L), env.time.scheduler.delays)
            assertEquals(listOf(ConnectionStatus.CONNECTING), env.statuses)
            fail = false
            env.time.advance(250)
            assertEquals(1, env.sockets.size)
            assertEquals(2, env.prepareCalls)
        }

    @Test
    fun `stop closes the socket, cancels timers and never reconnects`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            socket.send(Msg.event(goal(3, "home"))) // gap timer
            socket.send(Msg.event(AD_BREAK_END)) // frame
            val seen = env.statuses.size
            env.client.stop()
            assertTrue(socket.closedByClient)
            assertEquals(0, env.time.scheduler.pending)
            assertEquals(0, env.time.pendingFrames)
            env.time.advance(60_000)
            assertEquals(1, env.sockets.size)
            assertEquals(seen, env.statuses.size)
        }

    @Test
    fun `stop while prepare is still running makes no socket`() =
        runTest {
            val release = CompletableDeferred<Unit>()
            val env = LiveEnv(this, prepare = { release.await() })
            env.client.start()
            env.time.run()
            env.client.stop()
            release.complete(Unit)
            env.time.run()
            assertEquals(0, env.sockets.size)
        }

    @Test
    fun `a socket closed after stop is ignored`() =
        runTest {
            val env = LiveEnv(this)
            val socket = env.connected()
            env.client.stop()
            val seen = env.statuses.size
            socket.drop(1006) // already closed by the client: nothing happens
            env.time.advance(10_000)
            assertEquals(seen, env.statuses.size)
            assertEquals(1, env.sockets.size)
        }
}
