package org.matchday.live.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Cancels something scheduled. Calling it twice, or after the work ran, does nothing. */
fun interface Cancel {
    fun cancel()
}

/**
 * Runs work later. Injected everywhere timing matters (reconnect backoff, gap
 * timeout, vote retries, batching to frames, HTTP calls), so tests run it on
 * virtual time and never wait on real time (CLAUDE.md rule 4).
 *
 * Every task runs on the scheduler's one thread (the main thread in the app),
 * so the clients, reducers and the store are never touched concurrently.
 */
interface Scheduler {
    /** Runs [task] after [delayMs] ms. */
    fun schedule(
        delayMs: Long,
        task: () -> Unit,
    ): Cancel

    /** Runs [task] before the next frame is drawn, so everything queued until then renders once. */
    fun frame(task: () -> Unit): Cancel

    /** Runs suspending work (an HTTP call) whose result comes back on the scheduler's thread. */
    fun launch(block: suspend () -> Unit): Cancel
}

/** Suspends until the next frame (Choreographer in the app, a manual gate in tests). */
fun interface FrameClock {
    suspend fun awaitFrame()
}

/** A clock that never jumps (SystemClock.elapsedRealtime in the app). Never the wall clock (R-05). */
fun interface MonotonicClock {
    fun nowMs(): Long
}

/** The real scheduler: coroutines in [scope], whose dispatcher is injected (Main in the app, a test dispatcher in tests). */
class CoroutineScheduler(
    private val scope: CoroutineScope,
    private val frames: FrameClock,
) : Scheduler {
    override fun schedule(
        delayMs: Long,
        task: () -> Unit,
    ): Cancel {
        val job =
            scope.launch(start = CoroutineStart.DEFAULT) {
                delay(delayMs)
                task()
            }
        return Cancel { job.cancel() }
    }

    override fun frame(task: () -> Unit): Cancel {
        val job =
            scope.launch {
                frames.awaitFrame()
                task()
            }
        return Cancel { job.cancel() }
    }

    override fun launch(block: suspend () -> Unit): Cancel {
        val job = scope.launch { block() }
        return Cancel { job.cancel() }
    }
}

const val BACKOFF_START_MS = 250L
const val BACKOFF_MAX_MS = 5000L

/** Delay before the n-th retry in a row (0-based): 250 ms, doubling, capped at 5 s. */
fun backoffDelay(attempt: Int): Long {
    if (attempt >= 5) return BACKOFF_MAX_MS
    return minOf(BACKOFF_START_MS shl attempt, BACKOFF_MAX_MS)
}
