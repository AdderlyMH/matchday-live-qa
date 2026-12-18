package org.matchday.live.core

/*
 * The client's match state as a pure reducer: a snapshot, then events in seq
 * order. Ordering and dedupe across messages belong to LiveClient; the reducer
 * still ignores any event at or below the applied seq, so applying a batch
 * twice changes nothing (R-04). Every value is immutable.
 */

data class PollConfig(
    val id: String,
    val question: String,
    val options: List<PollOption>,
    /** null when only known from a snapshot of a closed poll. */
    val durationMs: Long?,
)

enum class PollPhase { NOT_OPEN, OPEN, CLOSED }

data class PollRuntime(
    val phase: PollPhase,
    val openedAtMs: Long?,
    /** The planned close while open (if the config is known), the actual close once closed. */
    val closesAtMs: Long?,
)

enum class FeedKind { KICK_OFF, GOAL, HALF_TIME, FULL_TIME, AD_BREAK_START, AD_BREAK_END, POLL_OPEN, POLL_CLOSE }

data class FeedItem(
    /** The event id: the stable key (feed-item--<id>). */
    val id: String,
    val seq: Long,
    val at: Long,
    val kind: FeedKind,
    val text: String,
)

data class MatchState(
    val home: Team,
    val away: Team,
    val score: Score,
    val period: String,
    /** Match clock value at server virtual time [clockAtMs]. */
    val clockMs: Long,
    val clockAtMs: Long,
)

data class GameState(
    val run: Long? = null,
    val appliedSeq: Long = 0,
    /** Latest server virtual time seen in the feed (snapshot time or event time). */
    val serverTimeMs: Long? = null,
    val match: MatchState? = null,
    val adBreakActive: Boolean = false,
    val pollConfigs: Map<String, PollConfig> = emptyMap(),
    val polls: Map<String, PollRuntime> = emptyMap(),
    val currentPollId: String? = null,
    val flags: Map<String, Boolean> = emptyMap(),
    /** Newest first. */
    val feed: List<FeedItem> = emptyList(),
) {
    companion object {
        val INITIAL = GameState()
    }
}

sealed interface GameAction {
    data class ApplySnapshot(
        val snapshot: Snapshot,
        val reset: Boolean,
    ) : GameAction

    data class ApplyEvents(
        val events: List<LiveEvent>,
    ) : GameAction

    data class ApplyPollConfigs(
        val polls: List<PollConfigWire>,
    ) : GameAction
}

const val FEED_LIMIT = 50

private val RUNNING_PERIODS = setOf("first_half", "second_half")

fun reduceGame(
    state: GameState,
    action: GameAction,
): GameState =
    when (action) {
        is GameAction.ApplySnapshot -> applySnapshot(state, action.snapshot, action.reset)
        is GameAction.ApplyEvents -> action.events.fold(state, ::applyEvent)
        is GameAction.ApplyPollConfigs -> applyConfigs(state, action.polls)
    }

private fun applySnapshot(
    state: GameState,
    s: Snapshot,
    reset: Boolean,
): GameState {
    val sameRun = !reset && state.run == s.run
    val pollConfigs = state.pollConfigs.toMutableMap()
    val polls = if (sameRun) state.polls.toMutableMap() else mutableMapOf()
    val poll = s.poll
    if (poll.id != null) {
        if (pollConfigs[poll.id] == null && poll.question != null) {
            val open = poll.state == "open"
            pollConfigs[poll.id] =
                PollConfig(
                    id = poll.id,
                    question = poll.question,
                    options = poll.options,
                    durationMs =
                        if (open && poll.openedAtMs != null && poll.closesAtMs != null) {
                            poll.closesAtMs - poll.openedAtMs
                        } else {
                            null
                        },
                )
        }
        polls[poll.id] =
            PollRuntime(
                phase =
                    when (poll.state) {
                        "open" -> PollPhase.OPEN
                        "closed" -> PollPhase.CLOSED
                        else -> PollPhase.NOT_OPEN
                    },
                openedAtMs = poll.openedAtMs,
                closesAtMs = poll.closesAtMs,
            )
    }
    return GameState(
        run = s.run,
        appliedSeq = s.lastSeq,
        serverTimeMs = s.virtualMs,
        match =
            MatchState(
                home = s.match.home,
                away = s.match.away,
                score = s.match.score,
                period = s.match.period,
                clockMs = s.match.matchClockMs,
                clockAtMs = s.virtualMs,
            ),
        adBreakActive = s.adBreak.active,
        pollConfigs = pollConfigs.toMap(),
        polls = polls.toMap(),
        currentPollId = poll.id,
        flags = s.flags,
        feed = if (sameRun) state.feed else emptyList(),
    )
}

private fun applyConfigs(
    state: GameState,
    list: List<PollConfigWire>,
): GameState {
    val pollConfigs = list.associate { it.id to PollConfig(it.id, it.question, it.options, it.durationMs) }
    // An open poll whose close time was unknown gets it now.
    val polls =
        state.polls.mapValues { (id, runtime) ->
            val duration = pollConfigs[id]?.durationMs
            val waiting = runtime.phase == PollPhase.OPEN && runtime.closesAtMs == null
            if (waiting && runtime.openedAtMs != null && duration != null) {
                runtime.copy(closesAtMs = runtime.openedAtMs + duration)
            } else {
                runtime
            }
        }
    return state.copy(pollConfigs = pollConfigs, polls = polls)
}

private fun applyEvent(
    state: GameState,
    event: LiveEvent,
): GameState {
    if (event.seq <= state.appliedSeq) return state
    val next =
        state.copy(
            appliedSeq = event.seq,
            serverTimeMs = maxOf(state.serverTimeMs ?: event.at, event.at),
        )
    val known = toKnownEvent(event)
    val match = next.match
    if (known == null || match == null) return next // unknown types still count their seq (R-08)
    return applyKnown(next, match, known)
}

private fun addFeed(
    state: GameState,
    event: LiveEvent,
    kind: FeedKind,
    text: String,
): GameState {
    if (state.feed.any { it.id == event.id }) return state
    val item = FeedItem(event.id, event.seq, event.at, kind, text)
    return state.copy(feed = (listOf(item) + state.feed).take(FEED_LIMIT))
}

/** The match clock value at server time [atMs]. */
private fun clockAt(
    match: MatchState,
    atMs: Long,
): Long {
    val running = match.period in RUNNING_PERIODS
    return match.clockMs + if (running) maxOf(0, atMs - match.clockAtMs) else 0
}

private fun withPeriod(
    match: MatchState,
    period: String,
    at: Long,
    clockMs: Long? = null,
): MatchState = match.copy(period = period, clockMs = clockMs ?: clockAt(match, at), clockAtMs = at)

private fun applyKnown(
    state: GameState,
    match: MatchState,
    known: KnownEvent,
): GameState {
    val event = known.event
    val at = event.at
    return when (known) {
        is KnownEvent.MatchStart -> {
            addFeed(state.copy(match = withPeriod(match, "first_half", at, 0)), event, FeedKind.KICK_OFF, "Kick-off")
        }

        is KnownEvent.HalfTime -> {
            addFeed(state.copy(match = withPeriod(match, "half_time", at)), event, FeedKind.HALF_TIME, "Half time")
        }

        is KnownEvent.MatchResume -> {
            state.copy(match = withPeriod(match, "second_half", at))
        }

        is KnownEvent.MatchEnd -> {
            addFeed(state.copy(match = withPeriod(match, "full_time", at)), event, FeedKind.FULL_TIME, "Full time")
        }

        is KnownEvent.Goal -> {
            val score =
                when (known.team) {
                    Side.HOME -> match.score.copy(home = match.score.home + 1)
                    Side.AWAY -> match.score.copy(away = match.score.away + 1)
                }
            val team = if (known.team == Side.HOME) match.home.name else match.away.name
            val scorer = known.scorer?.let { " ($it)" } ?: ""
            val text = "Goal: $team$scorer. ${score.home}–${score.away}"
            addFeed(state.copy(match = match.copy(score = score)), event, FeedKind.GOAL, text)
        }

        is KnownEvent.AdBreakStart -> {
            addFeed(state.copy(adBreakActive = true), event, FeedKind.AD_BREAK_START, "Ad break")
        }

        is KnownEvent.AdBreakEnd -> {
            addFeed(state.copy(adBreakActive = false), event, FeedKind.AD_BREAK_END, "Back to the match")
        }

        is KnownEvent.PollOpen -> {
            val id = known.pollId
            val phase = state.polls[id]?.phase
            if (phase == PollPhase.OPEN || phase == PollPhase.CLOSED) return state // never reopened (R-04)
            val config = state.pollConfigs[id]
            val duration = config?.durationMs
            val polls = state.polls + (id to PollRuntime(PollPhase.OPEN, at, duration?.let { at + it }))
            val text = if (config != null) "Poll open: ${config.question}" else "Poll open"
            addFeed(state.copy(polls = polls, currentPollId = id), event, FeedKind.POLL_OPEN, text)
        }

        is KnownEvent.PollClose -> {
            val id = known.pollId
            val runtime = state.polls[id]
            if (runtime?.phase == PollPhase.CLOSED) return state
            val polls = state.polls + (id to PollRuntime(PollPhase.CLOSED, runtime?.openedAtMs, at))
            val config = state.pollConfigs[id]
            val text = if (config != null) "Poll closed: ${config.question}" else "Poll closed"
            addFeed(state.copy(polls = polls), event, FeedKind.POLL_CLOSE, text)
        }

        is KnownEvent.FlagChange -> {
            state.copy(flags = state.flags + (known.name to known.enabled))
        }
    }
}

/** The match clock at server time [serverNowMs] (frozen when no server time is known). */
fun matchClockMs(
    state: GameState,
    serverNowMs: Long?,
): Long {
    val match = state.match ?: return 0
    return clockAt(match, serverNowMs ?: match.clockAtMs)
}

/** `MM:SS`, minutes not capped at 99. */
fun formatMatchClock(ms: Long): String {
    val totalSeconds = ms / 1000
    val minutes = totalSeconds / 60
    val seconds = totalSeconds % 60
    return "${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}"
}

private val PERIOD_LABELS =
    mapOf(
        "pre_match" to "Pre-match",
        "first_half" to "First half",
        "half_time" to "Half time",
        "second_half" to "Second half",
        "full_time" to "Full time",
    )

/** A readable period; a value this client does not know is shown as it is (R-08). */
fun periodLabel(period: String): String = PERIOD_LABELS[period] ?: period
