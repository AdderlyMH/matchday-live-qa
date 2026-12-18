package org.matchday.live.ui.overlay.v2

import org.matchday.live.core.ElementIds
import org.matchday.live.core.PollOptionView
import org.matchday.live.core.PollPanelPhase
import org.matchday.live.core.PollView
import org.matchday.live.core.UiState
import org.matchday.live.ui.OptionRow
import org.matchday.live.ui.PollPanelModel

/*
 * Overlay v2's screen model (phase 7B, R-07, docs/adr/0015): the texts and
 * ids of the connection notice, the ad cover and the poll card, from v2's
 * own table and builder. ScreenModel.from uses it when the UiState says
 * overlay v2; the screen model it gives must equal v1's (OverlayV2ModelTest).
 */

/** Every text overlay v2 shows, in one table. */
object OverlayCopy {
    const val RECONNECTING = "Reconnecting..."
    const val AD_COVER = "Ad break. The match is back soon."
    const val RESULTS = "Results"
    const val CLOSE_RESULTS = "Close results"
    const val YOUR_VOTE = "Your vote"
}

/** The overlay's share of the screen model. */
data class OverlayModel(
    val banner: String?,
    val adOverlay: String?,
    val poll: PollPanelModel?,
)

/** v2: the connection notice, the ad cover and the poll card for [ui]. */
fun overlayModelV2(ui: UiState): OverlayModel =
    OverlayModel(
        banner = OverlayCopy.RECONNECTING.takeIf { ui.connectionDown },
        adOverlay = OverlayCopy.AD_COVER.takeIf { ui.adVisible },
        poll = ui.poll?.let(::pollCard),
    )

private fun pollCard(poll: PollView): PollPanelModel {
    val results = poll.phase == PollPanelPhase.RESULTS
    return PollPanelModel(
        question = poll.question,
        countdown = poll.countdown.takeUnless { results },
        voteStatus = poll.voteStatus,
        resultsLabel = OverlayCopy.RESULTS.takeIf { results },
        rows = poll.options.map { choice(it, poll.selectable) },
        dismissText = OverlayCopy.CLOSE_RESULTS.takeIf { results },
    )
}

/** One choice: its name is its visible text, with the vote marker when it is the member's (WCAG 2.5.3). */
private fun choice(
    option: PollOptionView,
    selectable: Boolean,
): OptionRow =
    OptionRow(
        optionId = option.id,
        tag = ElementIds.pollOption(option.id),
        countTag = ElementIds.pollCount(option.id),
        label = option.label,
        buttonText = listOfNotNull(option.label, OverlayCopy.YOUR_VOTE.takeIf { option.chosen }).joinToString(". "),
        countText = "${option.count}",
        percentText = "${option.percent}%",
        selectable = selectable,
        chosen = option.chosen,
    )
