package org.matchday.live.ui

import org.matchday.live.core.ElementIds
import org.matchday.live.core.PollPanelPhase
import org.matchday.live.core.UiState
import org.matchday.live.ui.overlay.v2.overlayModelV2

/*
 * Every text and element id the screen shows, mapped from a UiState by pure
 * functions, so the Compose code only lays them out. Accessibility rule: a
 * control's accessible name comes from its visible text (merged semantics),
 * never from a different contentDescription, so the name always contains the
 * visible text (WCAG 2.5.3, the bug tv-web had).
 */

data class FeedRow(
    val tag: String,
    val text: String,
)

data class OptionRow(
    val optionId: String,
    /** poll-option--<id>: the button while open, the result row after close. */
    val tag: String,
    /** poll-count--<id>: digits only. */
    val countTag: String,
    val label: String,
    /** The button's visible text, which is also its accessible name. */
    val buttonText: String,
    val countText: String,
    val percentText: String,
    val selectable: Boolean,
    val chosen: Boolean,
)

data class PollPanelModel(
    val question: String,
    /** M:SS while open; null once closed (poll-countdown is absent then). */
    val countdown: String?,
    val voteStatus: String,
    /** "Results" once closed; null while open. */
    val resultsLabel: String?,
    val rows: List<OptionRow>,
    /** The dismiss button text once closed; null while open. */
    val dismissText: String?,
)

data class ScreenModel(
    /** "Reconnecting..." while either connection is down; null otherwise (the banner is absent). */
    val banner: String?,
    val homeName: String,
    val awayName: String,
    val homeScore: String,
    val awayScore: String,
    val clock: String,
    val period: String,
    val playerState: String,
    /** The ad overlay text while an ad break is active; null otherwise. */
    val adOverlay: String?,
    val poll: PollPanelModel?,
    val feed: List<FeedRow>,
    val feedEmptyText: String,
    val announcement: String,
    /** Shared id of the element that should have focus. */
    val focus: String,
    /** 1 (the classic overlay) or 2 (overlay.v2): which overlay draws the banner, the ad cover and the poll. */
    val overlayVersion: Int = 1,
) {
    companion object {
        const val RECONNECTING = "Reconnecting..."
        const val RESULTS = "Results"
        const val DISMISS = "Close results"
        const val YOUR_VOTE = "Your vote"
        const val AD_BREAK = "Ad break. The match is back soon."
        const val FEED_EMPTY = "Match events appear here."

        /**
         * The screen model for [ui]. With overlay v2 the banner, the ad cover
         * and the poll come from v2's own model (overlay/v2/OverlayModel.kt);
         * everything else is the same code for both versions.
         */
        fun from(ui: UiState): ScreenModel {
            val classic = classic(ui)
            if (ui.overlayVersion != 2) return classic
            val overlay = overlayModelV2(ui)
            return classic.copy(
                banner = overlay.banner,
                adOverlay = overlay.adOverlay,
                poll = overlay.poll,
                overlayVersion = 2,
            )
        }

        private fun classic(ui: UiState): ScreenModel {
            val match = ui.match
            val poll = ui.poll
            return ScreenModel(
                banner = if (ui.connectionDown) RECONNECTING else null,
                homeName = match?.homeName ?: "Home",
                awayName = match?.awayName ?: "Away",
                homeScore = (match?.homeScore ?: 0).toString(),
                awayScore = (match?.awayScore ?: 0).toString(),
                clock = match?.clock ?: "00:00",
                period = match?.period ?: "",
                playerState = ui.playerState,
                adOverlay = if (ui.adVisible) AD_BREAK else null,
                poll =
                    poll?.let { p ->
                        val open = p.phase == PollPanelPhase.OPEN
                        PollPanelModel(
                            question = p.question,
                            countdown = if (open) p.countdown else null,
                            voteStatus = p.voteStatus,
                            resultsLabel = if (open) null else RESULTS,
                            rows =
                                p.options.map { o ->
                                    OptionRow(
                                        optionId = o.id,
                                        tag = ElementIds.pollOption(o.id),
                                        countTag = ElementIds.pollCount(o.id),
                                        label = o.label,
                                        buttonText = if (o.chosen) "${o.label}. $YOUR_VOTE" else o.label,
                                        countText = o.count.toString(),
                                        percentText = "${o.percent}%",
                                        selectable = p.selectable,
                                        chosen = o.chosen,
                                    )
                                },
                            dismissText = if (open) null else DISMISS,
                        )
                    },
                feed = ui.feed.map { FeedRow(ElementIds.feedItem(it.id), it.text) },
                feedEmptyText = FEED_EMPTY,
                announcement = ui.announcement,
                focus = ui.focus,
            )
        }
    }
}
