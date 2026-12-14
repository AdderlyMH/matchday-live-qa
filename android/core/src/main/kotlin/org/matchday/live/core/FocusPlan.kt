package org.matchday.live.core

/**
 * Where focus goes after each state change, as pure functions (risk R-11; a
 * port of tv-web's reconcileFocus). The screen is a list of focus groups; each
 * group is a list of focusable shared element ids.
 *
 * - When the poll panel appears (a group shows items none of which it showed
 *   before), focus moves to its first item: the first option of a new poll,
 *   poll-dismiss after the poll closes.
 * - When the focused element disappears (dismiss, ad break, kill switch),
 *   focus moves to the nearest item left in its group, then to feed-list.
 * - The result is never empty: focus is never lost.
 */
object FocusPlan {
    /** Where focus goes when nothing better is left. Always on screen. */
    const val FALLBACK = ElementIds.FEED_LIST

    data class Group(
        val id: String,
        val items: List<String>,
        /** When this group shows new items (none of them shown before), focus moves to its first item. */
        val claimsFocus: Boolean = false,
    )

    data class Layout(
        val groups: List<Group>,
    ) {
        companion object {
            val EMPTY = Layout(emptyList())
        }
    }

    /** The focus layout of a screen: the poll panel, then the feed. */
    fun layoutOf(ui: UiState): Layout {
        val poll = ui.poll
        val pollItems =
            when {
                poll == null -> emptyList()
                poll.phase == PollPanelPhase.OPEN -> poll.options.map { ElementIds.pollOption(it.id) }
                else -> listOf(ElementIds.POLL_DISMISS)
            }
        return Layout(
            listOf(
                Group("poll", pollItems, claimsFocus = true),
                Group("feed", listOf(FALLBACK)),
            ),
        )
    }

    /** The focus target after the layout changes from [prev] to [next], with [focus] focused before. */
    fun next(
        prev: Layout,
        next: Layout,
        focus: String,
    ): String {
        for (group in next.groups) {
            if (!group.claimsFocus || group.items.isEmpty()) continue
            val before =
                prev.groups
                    .firstOrNull { it.id == group.id }
                    ?.items
                    .orEmpty()
            if (group.items.none { it in before }) return group.items.first()
        }

        if (contains(next, focus)) return focus

        val was = locate(prev, focus)
        if (was != null) {
            val groupId = prev.groups[was.first].id
            val same = next.groups.firstOrNull { it.id == groupId }
            if (same != null && same.items.isNotEmpty()) {
                return same.items[minOf(was.second, same.items.size - 1)]
            }
        }
        return fallback(next)
    }

    private fun locate(
        layout: Layout,
        id: String,
    ): Pair<Int, Int>? {
        layout.groups.forEachIndexed { g, group ->
            val index = group.items.indexOf(id)
            if (index >= 0) return g to index
        }
        return null
    }

    private fun contains(
        layout: Layout,
        id: String,
    ): Boolean = locate(layout, id) != null

    /** feed-list if it is on screen, else the first focusable, else feed-list anyway. */
    private fun fallback(layout: Layout): String {
        if (contains(layout, FALLBACK)) return FALLBACK
        return layout.groups
            .firstOrNull { it.items.isNotEmpty() }
            ?.items
            ?.first() ?: FALLBACK
    }
}
