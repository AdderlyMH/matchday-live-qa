package org.matchday.live.e2e.harness

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.ComposeTestRule

/**
 * Condition waits and reads on shared element ids. Every wait is
 * composeRule.waitUntil with a condition; Env.WAIT_MS only bounds a hang.
 */
object Ui {
    /** The text of the first node with [tag] (its own Text, joined), or null if there is none. */
    fun text(
        compose: ComposeTestRule,
        tag: String,
    ): String? =
        compose
            .onAllNodes(hasTestTag(tag), useUnmergedTree = true)
            .fetchSemanticsNodes()
            .firstOrNull()
            ?.let { node ->
                val own = node.config.getOrNull(SemanticsProperties.Text)
                if (own != null) {
                    own.joinToString("") { it.text }
                } else {
                    // A button: its visible text is in its child Text node.
                    node.children
                        .mapNotNull { it.config.getOrNull(SemanticsProperties.Text) }
                        .flatten()
                        .joinToString("") { it.text }
                }
            }

    fun focused(
        compose: ComposeTestRule,
        tag: String,
    ): Boolean =
        compose
            .onAllNodes(hasTestTag(tag), useUnmergedTree = true)
            .fetchSemanticsNodes()
            .firstOrNull()
            ?.config
            ?.getOrNull(SemanticsProperties.Focused) == true

    /** The id of the node that has focus, or null. */
    fun focusedTag(compose: ComposeTestRule): String? =
        compose
            .onAllNodes(
                androidx.compose.ui.test
                    .isFocused(),
                useUnmergedTree = true,
            ).fetchSemanticsNodes()
            .firstNotNullOfOrNull { it.config.getOrNull(SemanticsProperties.TestTag) }

    fun node(
        compose: ComposeTestRule,
        tag: String,
    ): SemanticsNodeInteraction = compose.onNode(hasTestTag(tag), useUnmergedTree = true)
}

/** Waits until [tag] shows exactly [expected]. */
fun MatchdayRule.waitForText(
    tag: String,
    expected: String,
) {
    runCatching { compose.waitUntil(Env.WAIT_MS) { text(tag) == expected } }
        .getOrElse { throw AssertionError("$tag never showed \"$expected\" (it shows \"${text(tag)}\")", it) }
}

/** Waits until a node with [tag] exists. */
fun MatchdayRule.waitForTag(tag: String) {
    runCatching { compose.waitUntil(Env.WAIT_MS) { exists(tag) } }
        .getOrElse { throw AssertionError("$tag never appeared", it) }
}

/** Waits until no node with [tag] exists. */
fun MatchdayRule.waitForGone(tag: String) {
    runCatching { compose.waitUntil(Env.WAIT_MS) { !exists(tag) } }
        .getOrElse { throw AssertionError("$tag never went away", it) }
}

/** Waits until [tag] has focus. */
fun MatchdayRule.waitForFocus(tag: String) {
    runCatching { compose.waitUntil(Env.WAIT_MS) { Ui.focused(compose, tag) } }
        .getOrElse { throw AssertionError("$tag never got focus (focus is on ${Ui.focusedTag(compose)})", it) }
}

/** The event ids of the feed, top to bottom (newest first). */
fun MatchdayRule.feedIds(): List<String> =
    compose
        .onAllNodes(
            androidx.compose.ui.test.SemanticsMatcher("feed item") {
                it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith("feed-item--") == true
            },
            useUnmergedTree = true,
        ).fetchSemanticsNodes()
        .map { it.config[SemanticsProperties.TestTag].removePrefix("feed-item--") }
