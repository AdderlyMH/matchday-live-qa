package org.matchday.live.core

/*
 * What the screen shows, derived from state by pure functions (a port of
 * tv-web's view-model). The Compose screen only draws a UiState; every rule
 * about what is visible lives here.
 */

data class PollOptionView(
    val id: String,
    val label: String,
    val count: Int,
    val percent: Int,
    /** The member's vote (sending, counted, or the one already on record). */
    val chosen: Boolean,
)

enum class PollPanelPhase { OPEN, RESULTS }

data class PollView(
    val id: String,
    val question: String,
    val phase: PollPanelPhase,
    val options: List<PollOptionView>,
    val total: Int,
    val countdown: String,
    val voteStatus: String,
    val selectable: Boolean,
)

data class MatchView(
    val homeName: String,
    val awayName: String,
    val homeShort: String,
    val awayShort: String,
    val homeScore: Int,
    val awayScore: Int,
    val clock: String,
    val period: String,
)

const val PLAYER_PLAYING = "playing"
const val PLAYER_AD = "ad"

data class UiState(
    val connectionDown: Boolean = true,
    val match: MatchView? = null,
    /** [PLAYER_PLAYING], or [PLAYER_AD] while an ad break is active. */
    val playerState: String = PLAYER_PLAYING,
    val adVisible: Boolean = false,
    val poll: PollView? = null,
    val feed: List<FeedItem> = emptyList(),
    /** Shared element id of the element that should have focus (FocusPlan). Never empty. */
    val focus: String = FocusPlan.FALLBACK,
    /** Text of the polite announcer (goals, a poll opening). */
    val announcement: String = "",
    /** 1 (the classic overlay, the default) or 2 (overlay.v2 on): which overlay draws the ad cover and the poll. */
    val overlayVersion: Int = 1,
)

data class ViewInput(
    val game: GameState,
    val tallies: TallyState = emptyMap(),
    val votes: Map<String, VoteStatus> = emptyMap(),
    val dismissed: Set<String> = emptySet(),
    val liveStatus: ConnectionStatus = ConnectionStatus.CONNECTED,
    val voteStatus: ConnectionStatus = ConnectionStatus.CONNECTED,
    val serverNowMs: Long? = null,
)

fun pollsEnabled(game: GameState): Boolean = game.flags["polls.enabled"] != false

/**
 * The poll panel shows only when ALL hold: the poll is open (or closed and its
 * results not dismissed yet), no ad break is active (R-01), the kill switch
 * polls.enabled is not off (R-06), and the poll's configuration is known.
 */
fun isPollPanelVisible(
    game: GameState,
    dismissed: Set<String>,
): Boolean {
    val id = game.currentPollId ?: return false
    val runtime = game.polls[id] ?: return false
    if (game.pollConfigs[id] == null) return false
    if (game.adBreakActive || !pollsEnabled(game)) return false
    if (runtime.phase == PollPhase.OPEN) return true
    return runtime.phase == PollPhase.CLOSED && id !in dismissed
}

private fun chosenOption(status: VoteStatus?): String? =
    when (status) {
        is VoteStatus.Sending -> status.optionId
        is VoteStatus.Voted -> status.optionId
        is VoteStatus.AlreadyVoted -> status.optionId
        else -> null
    }

private fun buildPoll(input: ViewInput): PollView? {
    val game = input.game
    if (!isPollPanelVisible(game, input.dismissed)) return null
    val id = game.currentPollId!!
    val config = game.pollConfigs.getValue(id)
    val runtime = game.polls.getValue(id)
    val tally = input.tallies[id]
    val total = tally?.total ?: 0
    val status = input.votes[id] ?: VoteStatus.Idle
    val chosen = chosenOption(status)
    val open = runtime.phase == PollPhase.OPEN
    val label = { optionId: String -> config.options.firstOrNull { it.id == optionId }?.label ?: optionId }
    return PollView(
        id = id,
        question = config.question,
        phase = if (open) PollPanelPhase.OPEN else PollPanelPhase.RESULTS,
        options =
            config.options.map { o ->
                val count = tally?.counts?.get(o.id) ?: 0
                PollOptionView(
                    id = o.id,
                    label = o.label,
                    count = count,
                    percent = if (total > 0) Math.round(count * 100.0 / total).toInt() else 0,
                    chosen = chosen == o.id,
                )
            },
        total = total,
        countdown = if (open) formatCountdown(timeLeftMs(runtime.closesAtMs, input.serverNowMs)) else "Closed",
        voteStatus = voteStatusText(status, label),
        selectable = open,
    )
}

/** v1, the classic overlay: the ad from the game, the poll panel from [isPollPanelVisible]. */
private fun overlayV1(input: ViewInput): OverlayParts =
    OverlayParts(
        playerState = if (input.game.adBreakActive) PLAYER_AD else PLAYER_PLAYING,
        adVisible = input.game.adBreakActive,
        poll = buildPoll(input),
    )

/**
 * The screen for one state. Focus and the announcement are the store's: they
 * depend on history. The overlay version is read from the game's flags here,
 * on every state (R-06, R-07): a flag_change swaps the overlay on the next frame.
 */
fun buildUiState(input: ViewInput): UiState {
    val game = input.game
    val m = game.match
    val version = overlayVersion(game.flags)
    val overlay = if (version == 2) overlayV2(input) else overlayV1(input)
    return UiState(
        connectionDown =
            input.liveStatus != ConnectionStatus.CONNECTED || input.voteStatus != ConnectionStatus.CONNECTED,
        match =
            m?.let {
                MatchView(
                    homeName = it.home.name,
                    awayName = it.away.name,
                    homeShort = it.home.shortName,
                    awayShort = it.away.shortName,
                    homeScore = it.score.home,
                    awayScore = it.score.away,
                    clock = formatMatchClock(matchClockMs(game, input.serverNowMs)),
                    period = periodLabel(it.period),
                )
            },
        playerState = overlay.playerState,
        adVisible = overlay.adVisible,
        poll = overlay.poll,
        feed = game.feed,
        overlayVersion = version,
    )
}
