package org.matchday.live.core

/**
 * The shared element ids of test-plan/element-ids.md, used as Compose testTags.
 * ElementIdsTest parses that table and fails if this object and the table
 * drift apart. Ids with a key use the table's template text, for example
 * `poll-option--<option id>`; the functions below fill the key in.
 */
object ElementIds {
    const val APP_ROOT = "app-root"
    const val CONNECTION_BANNER = "connection-banner"
    const val SCORE_BAR = "score-bar"
    const val SCORE_HOME = "score-home"
    const val SCORE_AWAY = "score-away"
    const val MATCH_CLOCK = "match-clock"
    const val MATCH_PERIOD = "match-period"
    const val PLAYER_SURFACE = "player-surface"
    const val PLAYER_STATE = "player-state"
    const val AD_OVERLAY = "ad-overlay"
    const val FEED_LIST = "feed-list"
    const val FEED_ITEM = "feed-item--<event id>"
    const val POLL_PANEL = "poll-panel"
    const val POLL_QUESTION = "poll-question"
    const val POLL_OPTION = "poll-option--<option id>"
    const val POLL_COUNT = "poll-count--<option id>"
    const val POLL_COUNTDOWN = "poll-countdown"
    const val POLL_VOTE_STATUS = "poll-vote-status"
    const val POLL_RESULTS_LABEL = "poll-results-label"
    const val POLL_DISMISS = "poll-dismiss"
    const val ANNOUNCER = "announcer"

    /** Every id and template this app uses, exactly as the table writes it. */
    val all: Set<String> =
        setOf(
            APP_ROOT,
            CONNECTION_BANNER,
            SCORE_BAR,
            SCORE_HOME,
            SCORE_AWAY,
            MATCH_CLOCK,
            MATCH_PERIOD,
            PLAYER_SURFACE,
            PLAYER_STATE,
            AD_OVERLAY,
            FEED_LIST,
            FEED_ITEM,
            POLL_PANEL,
            POLL_QUESTION,
            POLL_OPTION,
            POLL_COUNT,
            POLL_COUNTDOWN,
            POLL_VOTE_STATUS,
            POLL_RESULTS_LABEL,
            POLL_DISMISS,
            ANNOUNCER,
        )

    fun feedItem(eventId: String): String = FEED_ITEM.replace("<event id>", eventId)

    fun pollOption(optionId: String): String = POLL_OPTION.replace("<option id>", optionId)

    fun pollCount(optionId: String): String = POLL_COUNT.replace("<option id>", optionId)
}
