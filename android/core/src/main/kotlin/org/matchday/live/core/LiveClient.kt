package org.matchday.live.core

import kotlinx.coroutines.CancellationException

/**
 * Follows live-sim's `/live` feed, by the rules in live-sim/README.md (a port of
 * tv-web's live-client).
 *
 * - First connection, or after close code 4001 (a new run): no `since`. The
 *   snapshot replaces state and resets the applied seq.
 * - After any other drop: `since=<applied seq>&run=<run>`. `resumed` keeps
 *   state; a snapshot with `reset: true` drops it.
 * - Events with seq <= applied are dropped (duplicates, R-04). Events ahead of
 *   applied+1 wait in a buffer until the gap is filled, then go out in seq
 *   order (out-of-order arrival, R-01/R-04). A gap open for [GAP_TIMEOUT_MS]
 *   forces a reconnect with `since`, and the replay fills it.
 * - Everything accepted before the next frame goes out as ONE batch, so the UI
 *   renders once: ad_break_end and poll_open of the same tick paint together
 *   when both arrive before the frame. They are two messages: when a frame
 *   comes between them, the poll paints one frame later, which R-01 allows
 *   ("within one frame of ad-overlay being hidden"); never with the ad.
 * - Reconnects back off from 250 ms to 5 s.
 *
 * Not thread-safe: every call and callback runs on the scheduler's thread.
 */
class LiveClient(
    private val url: String,
    private val transport: LiveTransport,
    private val scheduler: Scheduler,
    private val onBatch: (LiveBatch) -> Unit,
    private val onStatus: (ConnectionStatus) -> Unit,
    /**
     * Runs before every connection without `since` (first one, new run), for
     * example to fetch the poll configuration. A failure counts as a failed
     * attempt and is retried with backoff.
     */
    private val prepare: (suspend () -> Unit)? = null,
) {
    private var socket: ClientSocket? = null
    private var connection: Any? = null
    private var stopped = true
    private var status: ConnectionStatus? = null
    private var runId: Long? = null

    /** Highest seq accepted into a batch (applied, or about to be at the next frame). */
    private var accepted = 0L

    /** No message yet on the current socket. */
    private var awaitingFirst = true

    /** Next connection goes without since. */
    private var fresh = true
    private var failures = 0

    /** A snapshot arrived on the open socket: report "connected" with its batch. */
    private var connectOnFlush = false
    private val buffer = HashMap<Long, LiveEvent>()
    private var pendingSnapshot: SnapshotUpdate? = null
    private val pendingEvents = ArrayList<LiveEvent>()
    private var cancelFrame: Cancel? = null
    private var cancelGap: Cancel? = null
    private var cancelReconnect: Cancel? = null
    private var cancelPrepare: Cancel? = null

    val appliedSeq: Long get() = accepted
    val run: Long? get() = runId

    fun start() {
        if (!stopped) return
        stopped = false
        setStatus(ConnectionStatus.CONNECTING)
        connect()
    }

    fun stop() {
        stopped = true
        cancelFrame?.cancel()
        cancelGap?.cancel()
        cancelReconnect?.cancel()
        cancelPrepare?.cancel()
        cancelFrame = null
        cancelGap = null
        cancelReconnect = null
        cancelPrepare = null
        detach()?.close()
    }

    private fun setStatus(next: ConnectionStatus) {
        if (stopped || status == next) return
        status = next
        onStatus(next)
    }

    private fun connect() {
        cancelReconnect = null
        if (stopped) return
        val resume = !fresh && runId != null
        val prepareStep = prepare
        if (resume || prepareStep == null) {
            open(resume)
            return
        }
        cancelPrepare =
            scheduler.launch {
                val ok =
                    try {
                        prepareStep()
                        true
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        false
                    }
                cancelPrepare = null
                if (ok) open(false) else failed()
            }
    }

    private fun open(resume: Boolean) {
        if (stopped) return
        val target = if (resume) "$url?since=$accepted&run=$runId" else url
        val token = Any()
        connection = token
        awaitingFirst = true
        buffer.clear()
        socket =
            transport.open(
                target,
                object : SocketListener {
                    override fun onMessage(text: String) {
                        if (connection === token) receive(text)
                    }

                    override fun onClosed(code: Int) {
                        if (connection === token) closed(code)
                    }
                },
            )
    }

    /** Forgets the current socket so its close is not treated as a drop. */
    private fun detach(): ClientSocket? {
        val current = socket
        socket = null
        connection = null
        return current
    }

    private fun receive(text: String) {
        when (val message = parseLiveMessage(text) ?: return) { // unknown or broken: ignored (R-08)
            is LiveMessage.SnapshotMessage -> {
                pendingSnapshot = SnapshotUpdate(message.snapshot, message.reset)
                pendingEvents.clear()
                accepted = message.snapshot.lastSeq
                runId = message.snapshot.run
                buffer.clear()
                clearGap()
                firstMessage()
                connectOnFlush = true
                requestFrame()
            }

            is LiveMessage.Resumed -> {
                if (message.run != runId) {
                    // Not our run: never resume into it. Start again from a snapshot.
                    fresh = true
                    detach()?.close()
                    cancelReconnect = scheduler.schedule(0) { connect() }
                    return
                }
                firstMessage()
                setStatus(ConnectionStatus.CONNECTED) // state is kept and already on screen
            }

            is LiveMessage.Event -> {
                if (awaitingFirst) return
                accept(message.event)
            }
        }
    }

    private fun firstMessage() {
        awaitingFirst = false
        fresh = false
        failures = 0
    }

    private fun accept(event: LiveEvent) {
        if (event.seq <= accepted || buffer.containsKey(event.seq)) return // duplicate (R-04)
        buffer[event.seq] = event
        var drained = false
        while (true) {
            val next = buffer.remove(accepted + 1) ?: break
            pendingEvents.add(next)
            accepted = next.seq
            drained = true
        }
        if (drained) requestFrame()
        if (buffer.isEmpty()) {
            clearGap()
        } else if (cancelGap == null) {
            cancelGap = scheduler.schedule(GAP_TIMEOUT_MS) { gapTimedOut() }
        }
    }

    private fun clearGap() {
        cancelGap?.cancel()
        cancelGap = null
    }

    private fun gapTimedOut() {
        cancelGap = null
        buffer.clear()
        detach()?.close()
        connect() // with since: the replay fills the gap
    }

    private fun requestFrame() {
        if (cancelFrame == null) cancelFrame = scheduler.frame { flush() }
    }

    private fun flush() {
        cancelFrame = null
        val snapshot = pendingSnapshot
        val events = pendingEvents.toList()
        pendingSnapshot = null
        pendingEvents.clear()
        val connected = connectOnFlush
        connectOnFlush = false
        if (snapshot != null) {
            onBatch(LiveBatch(snapshot, events, connected))
            if (connected) setStatus(ConnectionStatus.CONNECTED)
        } else if (events.isNotEmpty()) {
            onBatch(LiveBatch(null, events))
        }
    }

    private fun closed(code: Int) {
        socket = null
        connection = null
        connectOnFlush = false
        clearGap()
        buffer.clear()
        if (stopped) return
        if (code == CLOSE_NEW_RUN) {
            fresh = true
            failures = 0
            setStatus(ConnectionStatus.RECONNECTING)
            cancelReconnect = scheduler.schedule(0) { connect() }
            return
        }
        failed()
    }

    private fun failed() {
        if (stopped) return
        if (status == ConnectionStatus.CONNECTED) setStatus(ConnectionStatus.RECONNECTING)
        val delay = backoffDelay(failures)
        failures += 1
        cancelReconnect = scheduler.schedule(delay) { connect() }
    }

    companion object {
        const val GAP_TIMEOUT_MS = 2000L

        /** live-sim closes every socket with this code when a scenario is loaded or reset. */
        const val CLOSE_NEW_RUN = 4001
    }
}

data class SnapshotUpdate(
    val snapshot: Snapshot,
    val reset: Boolean,
)

data class LiveBatch(
    /** Applied first, when present: it replaces the client state. */
    val snapshot: SnapshotUpdate?,
    /** Then these, in seq order, with no gaps and no duplicates. */
    val events: List<LiveEvent>,
    /**
     * Only on a batch with a snapshot: true if the socket that sent it is still
     * open. The client counts as connected from this batch on, so the
     * connection banner goes in the same state change that paints the snapshot.
     */
    val connected: Boolean? = null,
)
