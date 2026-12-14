package org.matchday.live.core

/*
 * Follows vote-service's `/live` tally push (vote-service/README.md): the
 * first message is a `tally_snapshot`, then `poll_state` and `tally`. A tally
 * with a lower version than the one held is dropped (R-04). Close code 4001 is
 * a new run: reconnect at once, the new tally_snapshot replaces everything.
 * Other drops reconnect with backoff.
 */

data class PollTally(
    val pollId: String,
    /** vote-service's view of the poll: not_open, open, closed (or a value this client does not know). */
    val state: String?,
    val counts: Map<String, Int>,
    val total: Int,
    val version: Long,
)

typealias TallyState = Map<String, PollTally>

private val STATE_RANK = mapOf("not_open" to 0, "open" to 1, "closed" to 2)

/** Pure: the tallies after one message. Returns the same instance when nothing changes. */
fun reduceTallies(
    state: TallyState,
    message: VoteMessage,
): TallyState =
    when (message) {
        is VoteMessage.TallySnapshot -> {
            message.polls.associate { it.pollId to PollTally(it.pollId, it.state, it.counts, it.total, it.version) }
        }

        is VoteMessage.PollState -> {
            val held = state[message.pollId]
            val heldRank = STATE_RANK[held?.state] ?: -1
            val newRank = STATE_RANK[message.state] ?: heldRank
            if (held != null && newRank < heldRank) {
                state // moves forward only
            } else {
                state +
                    (
                        message.pollId to
                            PollTally(
                                pollId = message.pollId,
                                state = message.state,
                                counts = held?.counts ?: emptyMap(),
                                total = held?.total ?: 0,
                                version = maxOf(held?.version ?: 0, message.version),
                            )
                    )
            }
        }

        is VoteMessage.Tally -> {
            val held = state[message.pollId]
            if (held != null && message.version < held.version) {
                state // stale (R-04)
            } else {
                state +
                    (
                        message.pollId to
                            PollTally(message.pollId, held?.state, message.counts, message.total, message.version)
                    )
            }
        }
    }

/** Not thread-safe: every call and callback runs on the scheduler's thread. */
class VoteClient(
    private val url: String,
    private val transport: LiveTransport,
    private val scheduler: Scheduler,
    private val onTallies: (TallyState) -> Unit,
    private val onStatus: (ConnectionStatus) -> Unit,
) {
    private var socket: ClientSocket? = null
    private var connection: Any? = null
    private var stopped = true
    private var status: ConnectionStatus? = null
    private var tallies: TallyState = emptyMap()
    private var failures = 0
    private var cancelReconnect: Cancel? = null

    fun start() {
        if (!stopped) return
        stopped = false
        setStatus(ConnectionStatus.CONNECTING)
        connect()
    }

    fun stop() {
        stopped = true
        cancelReconnect?.cancel()
        cancelReconnect = null
        val current = socket
        socket = null
        connection = null
        current?.close()
    }

    private fun setStatus(next: ConnectionStatus) {
        if (stopped || status == next) return
        status = next
        onStatus(next)
    }

    private fun connect() {
        cancelReconnect = null
        if (stopped) return
        val token = Any()
        connection = token
        socket =
            transport.open(
                url,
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

    private fun receive(text: String) {
        val message = parseVoteMessage(text) ?: return // unknown or broken: ignored (R-08)
        if (message is VoteMessage.TallySnapshot) {
            failures = 0
            setStatus(ConnectionStatus.CONNECTED)
        }
        val next = reduceTallies(tallies, message)
        if (next === tallies) return
        tallies = next
        onTallies(next)
    }

    private fun closed(code: Int) {
        socket = null
        connection = null
        if (stopped) return
        if (status == ConnectionStatus.CONNECTED) setStatus(ConnectionStatus.RECONNECTING)
        if (code == LiveClient.CLOSE_NEW_RUN) {
            failures = 0
            cancelReconnect = scheduler.schedule(0) { connect() }
            return
        }
        val delay = backoffDelay(failures)
        failures += 1
        cancelReconnect = scheduler.schedule(delay) { connect() }
    }
}
