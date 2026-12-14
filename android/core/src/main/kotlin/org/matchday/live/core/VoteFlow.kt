package org.matchday.live.core

import kotlinx.coroutines.CancellationException

/*
 * Sending one member's vote on one poll (risks R-03, R-13). A port of
 * tv-web's vote-flow.
 *
 * - One Idempotency-Key per member and poll, made at the first attempt and
 *   reused for every retry, so a retry after a lost answer is counted once.
 * - "Voted" only on 201, or 200 (the idempotent replay). The server's answer
 *   is authoritative; the client never guesses from its countdown.
 * - Network errors, 5xx and 409 poll_not_open (vote-service has not applied
 *   poll_open yet) are retried with backoff, up to MAX_VOTE_ATTEMPTS.
 * - Once a vote is sending or counted, no vote for another option is sent.
 *   After a failure only the same option can be sent again (same key: the
 *   first attempt may have been committed).
 */

const val MAX_VOTE_ATTEMPTS = 5

data class VoteRequest(
    val pollId: String,
    val memberId: String,
    val optionId: String,
    val idempotencyKey: String,
)

data class VoteResponse(
    val status: Int,
    val body: String?,
)

/** Sends one attempt. Throws on a network error (no answer). */
fun interface SendVote {
    suspend fun send(request: VoteRequest): VoteResponse
}

sealed interface VoteStatus {
    data object Idle : VoteStatus

    data class Sending(
        val optionId: String,
        val attempt: Int,
    ) : VoteStatus

    data class Voted(
        val optionId: String,
    ) : VoteStatus

    data class AlreadyVoted(
        val optionId: String?,
    ) : VoteStatus

    data class PollClosed(
        val optionId: String,
    ) : VoteStatus

    data class Failed(
        val optionId: String,
    ) : VoteStatus
}

/** Not thread-safe: every call and callback runs on the scheduler's thread. */
class VoteFlow(
    private val pollId: String,
    private val memberId: String,
    private val sender: SendVote,
    private val scheduler: Scheduler,
    /** Makes an Idempotency-Key: 1-200 visible ASCII characters. */
    private val newKey: () -> String,
    private val onChange: (VoteStatus) -> Unit = {},
) {
    var status: VoteStatus = VoteStatus.Idle
        private set
    private var key: String? = null
    private var enabled = true
    private var disposed = false
    private var cancelRetry: Cancel? = null

    /** Starts sending a vote. Returns false if this vote may not be sent now. */
    fun vote(optionId: String): Boolean {
        if (disposed || !enabled) return false
        val current = status
        if (current is VoteStatus.Failed && current.optionId != optionId) return false
        if (current !is VoteStatus.Idle && current !is VoteStatus.Failed) return false
        val idempotencyKey = key ?: newKey().also { key = it }
        attempt(optionId, 1, idempotencyKey)
        return true
    }

    /** Kill switch (R-06): off refuses new votes and stops a scheduled retry. */
    fun setEnabled(value: Boolean) {
        if (enabled == value) return
        enabled = value
        val current = status
        val retry = cancelRetry
        if (!value && retry != null && current is VoteStatus.Sending) {
            retry.cancel()
            cancelRetry = null
            set(VoteStatus.Failed(current.optionId))
        }
    }

    fun dispose() {
        disposed = true
        cancelRetry?.cancel()
        cancelRetry = null
    }

    private fun set(next: VoteStatus) {
        status = next
        onChange(next)
    }

    private fun attempt(
        optionId: String,
        attempt: Int,
        idempotencyKey: String,
    ) {
        cancelRetry = null
        set(VoteStatus.Sending(optionId, attempt))
        val request = VoteRequest(pollId, memberId, optionId, idempotencyKey)
        scheduler.launch {
            val outcome =
                try {
                    interpret(sender.send(request), optionId)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    Outcome.Retry
                }
            settle(optionId, attempt, idempotencyKey, outcome)
        }
    }

    private fun settle(
        optionId: String,
        attempt: Int,
        idempotencyKey: String,
        outcome: Outcome,
    ) {
        if (disposed) return
        when (outcome) {
            is Outcome.Final -> {
                set(outcome.status)
            }

            Outcome.Retry -> {
                if (attempt >= MAX_VOTE_ATTEMPTS || !enabled) {
                    set(VoteStatus.Failed(optionId))
                } else {
                    cancelRetry =
                        scheduler.schedule(backoffDelay(attempt - 1)) { attempt(optionId, attempt + 1, idempotencyKey) }
                }
            }
        }
    }
}

private sealed interface Outcome {
    data object Retry : Outcome

    data class Final(
        val status: VoteStatus,
    ) : Outcome
}

private fun interpret(
    response: VoteResponse,
    optionId: String,
): Outcome {
    val status = response.status
    if (status == 201 || status == 200) {
        val accepted = parseVoteAccepted(response.body)
        return Outcome.Final(VoteStatus.Voted(accepted?.optionId ?: optionId))
    }
    if (status >= 500) return Outcome.Retry
    val error = parseErrorBody(response.body)
    if (status == 409) {
        when (error?.error) {
            "already_voted" -> return Outcome.Final(VoteStatus.AlreadyVoted(error.optionId))
            "poll_closed" -> return Outcome.Final(VoteStatus.PollClosed(optionId))
            "poll_not_open" -> return Outcome.Retry
        }
    }
    return Outcome.Final(VoteStatus.Failed(optionId))
}

/** The text of poll-vote-status (test-plan/element-ids.md). [label] turns an option id into its label. */
fun voteStatusText(
    status: VoteStatus,
    label: (String) -> String = { it },
): String =
    when (status) {
        VoteStatus.Idle -> ""
        is VoteStatus.Sending -> "Vote sent"
        is VoteStatus.Voted -> "Voted"
        is VoteStatus.AlreadyVoted -> status.optionId?.let { "Already voted: ${label(it)}" } ?: "Already voted"
        is VoteStatus.PollClosed -> "Poll closed: vote not counted"
        is VoteStatus.Failed -> "Could not send vote"
    }
