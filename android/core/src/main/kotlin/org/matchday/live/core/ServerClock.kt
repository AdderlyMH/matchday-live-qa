package org.matchday.live.core

/**
 * Server (virtual) time as the client sees it (risk R-05). The device's wall
 * clock is never read: a phone whose clock is minutes off still counts a poll
 * down correctly.
 *
 * - [sync]: an authoritative sample (a snapshot, GET /time). It may go
 *   backwards: a new run starts again at 0.
 * - [observe]: an event's time; it only moves the clock forward.
 * - [now]: in realtime mode, the last sample plus the monotonic time elapsed
 *   since; in manual mode (tests drive time with the control API) the last
 *   sample, frozen.
 */
enum class ClockMode { MANUAL, REALTIME }

class ServerClock(
    private val monotonic: MonotonicClock,
) {
    private var baseMs: Long? = null
    private var baseMonotonic = 0L

    var mode: ClockMode = ClockMode.MANUAL
        private set

    fun sync(
        virtualMs: Long,
        mode: ClockMode? = null,
    ) {
        if (mode != null) this.mode = mode
        baseMs = virtualMs
        baseMonotonic = monotonic.nowMs()
    }

    fun observe(virtualMs: Long) {
        val now = now()
        if (now == null || virtualMs > now) sync(virtualMs)
    }

    fun now(): Long? {
        val base = baseMs ?: return null
        if (mode == ClockMode.MANUAL) return base
        return base + maxOf(0, monotonic.nowMs() - baseMonotonic)
    }
}

/** Time left until [closesAtMs] by the server clock, never below 0; null if either is unknown. */
fun timeLeftMs(
    closesAtMs: Long?,
    serverNowMs: Long?,
): Long? {
    if (closesAtMs == null || serverNowMs == null) return null
    return maxOf(0, closesAtMs - serverNowMs)
}

/** `M:SS`, whole seconds rounded up (so 0:00 shows only when the time is really up). */
fun formatCountdown(ms: Long?): String {
    if (ms == null) return "--:--"
    val totalSeconds = (ms + 999) / 1000
    val minutes = totalSeconds / 60
    val seconds = totalSeconds % 60
    return "$minutes:${seconds.toString().padStart(2, '0')}"
}
