package org.matchday.live.core

/*
 * Overlay v2 (phase 7B, R-07, docs/adr/0015): the rewrite of what sits over
 * the player - the ad cover, the poll card and the player-state text - behind
 * the flag overlay.v2. v1 (buildPoll and the ad fields in UiState.kt) stays
 * the default and the kill switch.
 *
 * Not a copy of v1: one decision ([topLayer]) puts up exactly one layer, so
 * the ad cover and the poll card can never be up together by construction (v1
 * derives them from two conditions and relies on isPollPanelVisible checking
 * the ad); the poll card's rule ([pollCandidate]) knows nothing about the ad;
 * rows are built by [pollRows]; the player-state text comes from one table
 * ([PLAYER_STATE_TEXT]). The screen it gives must equal v1's (OverlayV2Test).
 */

/** The flag that selects overlay v2 (a live-sim flag, test-plan/parity). */
const val OVERLAY_V2_FLAG = "overlay.v2"

/**
 * The overlay version for [flags]: 2 only when overlay.v2 is exactly true;
 * missing or false means v1 (a non-boolean value never reaches the flags,
 * Messages drops it). Called on every derivation, never cached (R-06).
 */
fun overlayVersion(flags: Map<String, Boolean>): Int = if (flags[OVERLAY_V2_FLAG] == true) 2 else 1

/** What v2 puts over the player: exactly one layer, or none. */
sealed interface OverlayLayer {
    data object None : OverlayLayer

    data object AdCover : OverlayLayer

    data class PollCard(
        val poll: PollView,
    ) : OverlayLayer
}

/** The ad cover goes over everything (R-01); then the poll card if there is one. */
fun topLayer(
    adBreakActive: Boolean,
    poll: PollView?,
): OverlayLayer =
    when {
        adBreakActive -> OverlayLayer.AdCover
        poll != null -> OverlayLayer.PollCard(poll)
        else -> OverlayLayer.None
    }

/** v2's player-state text for each layer: the ad cover means the ad is playing. */
val PLAYER_STATE_TEXT: Map<Boolean, String> = mapOf(true to PLAYER_AD, false to PLAYER_PLAYING)

/** The overlay's share of a UiState. */
data class OverlayParts(
    val playerState: String,
    val adVisible: Boolean,
    val poll: PollView?,
)

/** v2: the overlay's fields of the screen for [input]. */
fun overlayV2(input: ViewInput): OverlayParts {
    val candidate = pollCandidate(input)
    val layer = topLayer(input.game.adBreakActive, candidate)
    val adCover = layer == OverlayLayer.AdCover
    return OverlayParts(
        playerState = PLAYER_STATE_TEXT.getValue(adCover),
        adVisible = adCover,
        poll = (layer as? OverlayLayer.PollCard)?.poll,
    )
}

/**
 * The poll card v2 would show if nothing covered it: the current poll, its
 * configuration known, the polls kill switch not off (R-06), open - or closed
 * with its results not dismissed yet. Whether the ad covers it is [topLayer]'s
 * decision, not this one's.
 */
private fun pollCandidate(input: ViewInput): PollView? {
    val game = input.game
    val id = game.currentPollId ?: return null
    val runtime = game.polls[id] ?: return null
    val config = game.pollConfigs[id] ?: return null
    if (!pollsEnabled(game)) return null
    val open = runtime.phase == PollPhase.OPEN
    val resultsShowing = runtime.phase == PollPhase.CLOSED && id !in input.dismissed
    if (!open && !resultsShowing) return null
    val status = input.votes[id] ?: VoteStatus.Idle
    val tally = input.tallies[id]
    return PollView(
        id = id,
        question = config.question,
        phase = if (open) PollPanelPhase.OPEN else PollPanelPhase.RESULTS,
        options = pollRows(config, tally, memberChoice(status)),
        total = tally?.total ?: 0,
        countdown = if (open) formatCountdown(timeLeftMs(runtime.closesAtMs, input.serverNowMs)) else "Closed",
        voteStatus =
            voteStatusText(
                status,
            ) { optionId -> config.options.find { it.id == optionId }?.label ?: optionId },
        selectable = open,
    )
}

/** The option the member's vote is on, while sending, once counted, or already on record. */
private fun memberChoice(status: VoteStatus): String? =
    when (status) {
        is VoteStatus.Sending -> status.optionId
        is VoteStatus.Voted -> status.optionId
        is VoteStatus.AlreadyVoted -> status.optionId
        else -> null
    }

/** One row per configured option, in configuration order, with its share rounded half up. */
private fun pollRows(
    config: PollConfig,
    tally: PollTally?,
    chosen: String?,
): List<PollOptionView> {
    val total = tally?.total ?: 0
    return config.options.map { option ->
        val count = tally?.counts?.get(option.id) ?: 0
        PollOptionView(
            id = option.id,
            label = option.label,
            count = count,
            percent = if (total == 0) 0 else (200 * count + total) / (2 * total),
            chosen = option.id == chosen,
        )
    }
}
