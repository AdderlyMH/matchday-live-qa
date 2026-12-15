package org.matchday.live.e2e.harness

import android.os.SystemClock
import android.util.Log

/**
 * One logcat line per harness step (tag MatchdayE2E), with the time since the
 * session started: clock advances, network switches, waits and how long they
 * took, and the connection-level messages the app received (snapshot,
 * resumed, tally_snapshot). Read it with `adb logcat -s MatchdayE2E`; the
 * failure artifacts' logcat.txt has it too. Built to triage a slow or failed
 * run from the CI logs without a rerun.
 */
object StepLog {
    const val TAG = "MatchdayE2E"

    @Volatile
    private var startedAt = SystemClock.elapsedRealtime()

    fun reset(what: String) {
        startedAt = SystemClock.elapsedRealtime()
        i("---- $what")
    }

    fun elapsed(): Long = SystemClock.elapsedRealtime() - startedAt

    fun i(message: String) {
        Log.i(TAG, "+${elapsed()}ms $message")
    }

    /** Runs [block] and logs how long it took. */
    fun <T> timed(
        what: String,
        block: () -> T,
    ): T {
        val from = SystemClock.elapsedRealtime()
        try {
            return block()
        } finally {
            i("$what (${SystemClock.elapsedRealtime() - from} ms)")
        }
    }
}
