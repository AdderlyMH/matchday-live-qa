package org.matchday.live.testkit

/** One semantics node as the frame recorder saw it. */
data class FrameNode(
    /** The shared element id (testTag), if any. */
    val tag: String?,
    /** The node can take focus. */
    val focusable: Boolean,
    /** The node has focus. */
    val focused: Boolean,
)

/**
 * The invariants checked on every frame of every instrumented test (the
 * Android form of tv-web's recorder invariants, docs/adr/0006 and 0008):
 * - I1 (R-01): ad-overlay and poll-panel are never present together.
 * - I2 (R-11): once the app is ready, if anything can take focus, something has it.
 * - I3 (R-04): no two nodes share a feed-item tag.
 * Pure, so it is unit-tested; the recorder on the device feeds it each frame.
 */
object FrameInvariants {
    fun check(
        frame: List<FrameNode>,
        ready: Boolean,
    ): List<String> {
        val violations = mutableListOf<String>()
        val tags = frame.mapNotNull { it.tag }
        if ("ad-overlay" in tags && "poll-panel" in tags) {
            violations += "I1 ad-overlay and poll-panel are present in the same frame"
        }
        val focusable = frame.filter { it.focusable }
        if (ready && focusable.isNotEmpty() && frame.none { it.focused }) {
            violations +=
                "I2 no element has focus; focusable: " + focusable.joinToString(", ") { it.tag ?: "(untagged)" }
        }
        tags
            .filter { it.startsWith("feed-item--") }
            .groupingBy { it }
            .eachCount()
            .filter { it.value > 1 }
            .forEach { (tag, count) -> violations += "I3 $tag appears $count times" }
        return violations
    }
}
