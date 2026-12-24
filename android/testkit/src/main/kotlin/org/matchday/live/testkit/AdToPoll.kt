package org.matchday.live.testkit

/** What the frame recorder saw of R-01 on one logged frame. */
data class AdPollFrame(
    val frame: Long,
    val ad: Boolean,
    val poll: Boolean,
)

/**
 * "poll-panel is visible within one frame of ad-overlay being hidden, and
 * never while ad-overlay is visible" (VOTE-003, VOTE-005, PARITY-001; R-01).
 * ad_break_end and poll_open are two messages: when a frame comes between
 * them, the app draws one frame with neither, which the rule allows.
 * Pure, so it is unit-tested; the scenario tests feed it the recorder's log.
 */
object AdToPoll {
    /** "Within one frame": the most frames with neither between the ad and the poll. */
    private const val MAX_FRAMES_WITH_NEITHER = 1L

    /**
     * What breaks the rule in [log] (the recorder's states, oldest first), or
     * null when it holds. The recorder logs a state only when it changes, so
     * the frames with neither are counted by frame number, not by entry.
     */
    fun problem(log: List<AdPollFrame>): String? {
        log.firstOrNull { it.ad && it.poll }?.let { return "ad-overlay and poll-panel are both on frame ${it.frame}" }
        val lastAd = log.indexOfLast { it.ad }
        if (lastAd < 0) return "the recorder never saw ad-overlay"
        val after = log.drop(lastAd + 1)
        val poll = after.firstOrNull { it.poll } ?: return "the recorder saw no poll-panel after ad-overlay"
        val adGone = after.first()
        val withNeither = poll.frame - adGone.frame
        if (withNeither <= MAX_FRAMES_WITH_NEITHER) return null
        return "poll-panel came $withNeither frames after the first frame without ad-overlay " +
            "(at most $MAX_FRAMES_WITH_NEITHER): frames ${adGone.frame} to ${poll.frame}"
    }
}
