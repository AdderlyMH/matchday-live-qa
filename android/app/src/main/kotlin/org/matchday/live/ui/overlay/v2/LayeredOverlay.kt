package org.matchday.live.ui.overlay.v2

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.matchday.live.core.ElementIds
import org.matchday.live.ui.FocusTargets
import org.matchday.live.ui.OptionRow
import org.matchday.live.ui.OverlaySlots
import org.matchday.live.ui.Palette
import org.matchday.live.ui.PollPanelModel
import org.matchday.live.ui.ScreenModel

/*
 * Overlay v2's Compose tree (phase 7B, R-07, docs/adr/0015): the connection
 * notice, the ad cover and the poll card. One decision ([Layer.of]) picks the
 * layer, so the cover and the card are never composed together; rows are
 * keyed composables that read only their own row. Same shared ids, texts,
 * semantics and focus targets as v1, so the semantics tree is the same; the
 * only difference allowed is the overlay version on app-root (AD-003).
 */

private val Shape = RoundedCornerShape(12.dp)
private val MinTarget = 56.dp
private val Ring = 4.dp

/** What v2 puts over the player: exactly one layer, or none. */
private sealed interface Layer {
    data class Cover(
        val text: String,
    ) : Layer

    data class Card(
        val poll: PollPanelModel,
    ) : Layer

    data object Nothing : Layer

    companion object {
        /** The ad cover goes over everything (R-01); then the card if there is one. */
        fun of(model: ScreenModel): Layer = model.adOverlay?.let(::Cover) ?: model.poll?.let(::Card) ?: Nothing
    }
}

/** v2's slots for [model]: the banner, and the one layer [Layer.of] picked. */
internal fun layeredOverlay(
    model: ScreenModel,
    targets: FocusTargets,
    onActivate: (String) -> Unit,
    onFocused: (String) -> Unit,
): OverlaySlots {
    val layer = Layer.of(model)
    return OverlaySlots(
        banner = model.banner?.let { text -> { ConnectionNotice(text) } },
        cover = (layer as? Layer.Cover)?.let { cover -> { AdCover(cover.text) } },
        card = (layer as? Layer.Card)?.let { card -> { PollCard(card.poll, targets, onActivate, onFocused) } },
    )
}

@Composable
private fun ConnectionNotice(text: String) {
    Text(
        text = text,
        color = Palette.Text,
        fontSize = 18.sp,
        modifier =
            Modifier
                .fillMaxWidth()
                .background(Palette.Banner, Shape)
                .padding(12.dp)
                .semantics { liveRegion = LiveRegionMode.Polite }
                .testTag(ElementIds.CONNECTION_BANNER),
    )
}

@Composable
private fun BoxScope.AdCover(text: String) {
    Box(
        modifier =
            Modifier
                .fillMaxSize()
                .background(Palette.Accent, Shape)
                .testTag(ElementIds.AD_OVERLAY),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text,
            color = Palette.OnAccent,
            fontSize = 20.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(16.dp),
        )
    }
}

@Composable
private fun PollCard(
    poll: PollPanelModel,
    targets: FocusTargets,
    onActivate: (String) -> Unit,
    onFocused: (String) -> Unit,
) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(Palette.Surface, Shape)
                .verticalScroll(rememberScrollState())
                .padding(12.dp)
                .testTag(ElementIds.POLL_PANEL),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        CardHeader(poll)
        poll.rows.forEach { row -> ChoiceRow(row, targets, onActivate, onFocused) }
        Text(
            poll.voteStatus,
            color = Palette.Text,
            fontSize = 18.sp,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag(ElementIds.POLL_VOTE_STATUS),
        )
        poll.dismissText?.let { text ->
            ChoiceButton(
                ElementIds.POLL_DISMISS,
                text,
                chosen = false,
                targets,
                onFocused,
            ) { onActivate(ElementIds.POLL_DISMISS) }
        }
    }
}

@Composable
private fun CardHeader(poll: PollPanelModel) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            poll.question,
            color = Palette.Text,
            fontSize = 20.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.weight(1f).semantics { heading() }.testTag(ElementIds.POLL_QUESTION),
        )
        poll.countdown?.let {
            Text(it, color = Palette.Text, fontSize = 18.sp, modifier = Modifier.testTag(ElementIds.POLL_COUNTDOWN))
        }
        poll.resultsLabel?.let {
            Text(
                it,
                color = Palette.Accent,
                fontSize = 18.sp,
                modifier = Modifier.testTag(ElementIds.POLL_RESULTS_LABEL),
            )
        }
    }
}

/** One choice: a button while the poll is open, a result row after it closed; its count beside it. */
@Composable
private fun ChoiceRow(
    row: OptionRow,
    targets: FocusTargets,
    onActivate: (String) -> Unit,
    onFocused: (String) -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.weight(1f)) {
            if (row.selectable) {
                ChoiceButton(row.tag, row.buttonText, row.chosen, targets, onFocused) { onActivate(row.tag) }
            } else {
                Text(
                    row.buttonText,
                    color = Palette.Text,
                    fontSize = 18.sp,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = MinTarget)
                            .background(if (row.chosen) Palette.Chosen else Palette.Background, Shape)
                            .padding(16.dp)
                            .testTag(row.tag),
                )
            }
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.widthIn(min = MinTarget)) {
            Text(row.countText, color = Palette.Text, fontSize = 18.sp, modifier = Modifier.testTag(row.countTag))
            Text(row.percentText, color = Palette.TextMuted, fontSize = 14.sp)
        }
    }
}

/**
 * A button whose accessible name is its visible text, at least [MinTarget]
 * tall, with a focus ring, registered under its shared id in [targets] so
 * FocusPlan's target can be focused even in touch mode.
 */
@Composable
private fun ChoiceButton(
    tag: String,
    text: String,
    chosen: Boolean,
    targets: FocusTargets,
    onFocused: (String) -> Unit,
    onClick: () -> Unit,
) {
    var hasFocus by remember { mutableStateOf(false) }
    Button(
        onClick = onClick,
        shape = Shape,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = if (chosen) Palette.Chosen else Palette.Accent,
                contentColor = if (chosen) Palette.Text else Palette.OnAccent,
            ),
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = MinTarget)
                .testTag(tag)
                .then(if (hasFocus) Modifier.border(Ring, Palette.FocusRing, Shape) else Modifier)
                .focusRequester(targets.of(tag))
                .onFocusChanged { state ->
                    hasFocus = state.isFocused
                    if (state.isFocused) onFocused(tag)
                }.focusProperties { canFocus = true },
    ) {
        Text(text, fontSize = 18.sp)
    }
}
