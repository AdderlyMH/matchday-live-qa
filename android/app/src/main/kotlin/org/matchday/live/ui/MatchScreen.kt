package org.matchday.live.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.matchday.live.MatchViewModel
import org.matchday.live.core.ElementIds
import org.matchday.live.core.UiState

/** Minimum touch target (Material and WCAG 2.5.8 guidance); every control is at least this tall. */
private val TouchTarget = 56.dp
private val FocusRingWidth = 4.dp
private val CardShape = RoundedCornerShape(12.dp)

@Composable
fun MatchScreen(viewModel: MatchViewModel) {
    val ui by viewModel.state.collectAsStateWithLifecycle()
    // Back never leaves the match screen during a show (FOCUS-001): it closes
    // the poll results if they show, otherwise it does nothing. See ADR 0007.
    BackHandler(enabled = true) { viewModel.back() }
    MatchContent(ui, onActivate = viewModel::activate, onFocused = viewModel::focusMoved)
}

/** Remembers one FocusRequester per shared element id, so FocusPlan's target can be focused by id. */
private class FocusTargets {
    private val requesters = HashMap<String, FocusRequester>()

    fun of(id: String): FocusRequester = requesters.getOrPut(id) { FocusRequester() }

    fun request(id: String) {
        // The target is composed in this frame (FocusPlan only names visible
        // elements); requestFocus returns false if it cannot take focus.
        requesters[id]?.requestFocus()
    }
}

@Composable
fun MatchContent(
    ui: UiState,
    onActivate: (String) -> Unit,
    onFocused: (String) -> Unit,
) {
    val model = ScreenModel.from(ui)
    val targets = remember { FocusTargets() }
    val focusKey = model.focus to (model.poll?.resultsLabel != null) to (model.poll != null)
    LaunchedEffect(focusKey) { targets.request(model.focus) }

    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .background(Palette.Background)
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .semantics { testTagsAsResourceId = true }
                .testTag(ElementIds.APP_ROOT)
                .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        model.banner?.let { ConnectionBanner(it) }
        ScoreBar(model)
        PlayerSurface(model)
        model.poll?.let { PollPanel(it, targets, onActivate, onFocused) }
        FeedList(model, targets, onFocused, Modifier.weight(1f))
        Announcer(model.announcement)
    }
}

@Composable
private fun ConnectionBanner(text: String) {
    Text(
        text = text,
        color = Palette.Text,
        fontSize = 18.sp,
        modifier =
            Modifier
                .fillMaxWidth()
                .background(Palette.Banner, CardShape)
                .padding(12.dp)
                .semantics { liveRegion = LiveRegionMode.Polite }
                .testTag(ElementIds.CONNECTION_BANNER),
    )
}

@Composable
private fun ScoreBar(model: ScreenModel) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(Palette.Surface, CardShape)
                .padding(12.dp)
                .testTag(ElementIds.SCORE_BAR),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(model.homeName, color = Palette.Text, fontSize = 16.sp)
            Text(model.awayName, color = Palette.Text, fontSize = 16.sp)
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(
                model.homeScore,
                color = Palette.Text,
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.testTag(ElementIds.SCORE_HOME),
            )
            Text(
                model.awayScore,
                color = Palette.Text,
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.testTag(ElementIds.SCORE_AWAY),
            )
        }
        Spacer(Modifier.widthIn(min = 16.dp))
        Column(horizontalAlignment = Alignment.End) {
            Text(
                model.clock,
                color = Palette.Text,
                fontSize = 18.sp,
                modifier = Modifier.testTag(ElementIds.MATCH_CLOCK),
            )
            Text(
                model.period,
                color = Palette.TextMuted,
                fontSize = 16.sp,
                modifier = Modifier.testTag(ElementIds.MATCH_PERIOD),
            )
        }
    }
}

@Composable
private fun PlayerSurface(model: ScreenModel) {
    Box(
        modifier =
            Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .background(Palette.Player, CardShape)
                .testTag(ElementIds.PLAYER_SURFACE),
    ) {
        Text(
            text = model.playerState,
            color = Palette.TextMuted,
            fontSize = 16.sp,
            modifier =
                Modifier
                    .align(Alignment.TopStart)
                    .padding(12.dp)
                    .testTag(ElementIds.PLAYER_STATE),
        )
        Text(
            text = "Live match",
            color = Palette.Text,
            fontSize = 20.sp,
            modifier = Modifier.align(Alignment.Center),
        )
        model.adOverlay?.let { text ->
            Box(
                modifier =
                    Modifier
                        .fillMaxSize()
                        .background(Palette.Accent, CardShape)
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
    }
}

/** A visible focus ring for keyboard and D-pad focus. */
private fun Modifier.focusRing(
    focused: Boolean,
    shape: Shape,
): Modifier = if (focused) border(FocusRingWidth, Palette.FocusRing, shape) else this

@Composable
private fun PollPanel(
    poll: PollPanelModel,
    targets: FocusTargets,
    onActivate: (String) -> Unit,
    onFocused: (String) -> Unit,
) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(Palette.Surface, CardShape)
                .padding(12.dp)
                .testTag(ElementIds.POLL_PANEL),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                poll.question,
                color = Palette.Text,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
                modifier =
                    Modifier
                        .weight(1f)
                        .semantics { heading() }
                        .testTag(ElementIds.POLL_QUESTION),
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
        poll.rows.forEach { row -> OptionRowView(row, targets, onActivate, onFocused) }
        Text(
            poll.voteStatus,
            color = Palette.Text,
            fontSize = 18.sp,
            modifier =
                Modifier
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .testTag(ElementIds.POLL_VOTE_STATUS),
        )
        poll.dismissText?.let { text ->
            FocusButton(
                tag = ElementIds.POLL_DISMISS,
                text = text,
                targets = targets,
                onFocused = onFocused,
                onClick = { onActivate(ElementIds.POLL_DISMISS) },
            )
        }
    }
}

@Composable
private fun OptionRowView(
    row: OptionRow,
    targets: FocusTargets,
    onActivate: (String) -> Unit,
    onFocused: (String) -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.weight(1f)) {
            if (row.selectable) {
                FocusButton(
                    tag = row.tag,
                    text = row.buttonText,
                    targets = targets,
                    onFocused = onFocused,
                    chosen = row.chosen,
                    onClick = { onActivate(row.tag) },
                )
            } else {
                // After close: a result row, not a button.
                Text(
                    row.buttonText,
                    color = Palette.Text,
                    fontSize = 18.sp,
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = TouchTarget)
                            .background(if (row.chosen) Palette.Chosen else Palette.Background, CardShape)
                            .padding(16.dp)
                            .testTag(row.tag),
                )
            }
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.widthIn(min = 56.dp)) {
            Text(row.countText, color = Palette.Text, fontSize = 18.sp, modifier = Modifier.testTag(row.countTag))
            Text(row.percentText, color = Palette.TextMuted, fontSize = 14.sp)
        }
    }
}

/**
 * A button whose accessible name is its visible text (no contentDescription),
 * at least [TouchTarget] tall, with a focus ring. It can take focus by D-pad,
 * keyboard or FocusRequester even in touch mode, so FocusPlan's target works.
 */
@Composable
private fun FocusButton(
    tag: String,
    text: String,
    targets: FocusTargets,
    onFocused: (String) -> Unit,
    onClick: () -> Unit,
    chosen: Boolean = false,
) {
    var focused by remember { mutableStateOf(false) }
    Button(
        onClick = onClick,
        shape = CardShape,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = if (chosen) Palette.Chosen else Palette.Accent,
                contentColor = if (chosen) Palette.Text else Palette.OnAccent,
            ),
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = TouchTarget)
                .testTag(tag)
                .focusRing(focused, CardShape)
                .focusRequester(targets.of(tag))
                .onFocusChanged {
                    focused = it.isFocused
                    if (it.isFocused) onFocused(tag)
                }.focusProperties { canFocus = true },
    ) {
        Text(text, fontSize = 18.sp)
    }
}

@Composable
private fun FeedList(
    model: ScreenModel,
    targets: FocusTargets,
    onFocused: (String) -> Unit,
    modifier: Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    LazyColumn(
        modifier =
            modifier
                .fillMaxWidth()
                .background(Palette.Surface, CardShape)
                .focusRing(focused, CardShape)
                .testTag(ElementIds.FEED_LIST)
                .focusRequester(targets.of(ElementIds.FEED_LIST))
                .onFocusChanged {
                    focused = it.isFocused
                    if (it.isFocused) onFocused(ElementIds.FEED_LIST)
                }.focusable(),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (model.feed.isEmpty()) {
            item(key = "empty") {
                Text(
                    model.feedEmptyText,
                    color = Palette.TextMuted,
                    fontSize = 16.sp,
                    modifier = Modifier.padding(12.dp),
                )
            }
        }
        items(model.feed, key = { it.tag }) { row ->
            Text(
                row.text,
                color = Palette.Text,
                fontSize = 16.sp,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp)
                        .testTag(row.tag),
            )
        }
    }
}

/**
 * The polite live region (`announcer`): goals and a poll opening. Visually
 * hidden (1 dp, clipped) but in the accessibility tree, where TalkBack reads
 * changes and tests can read the text by its id. While there is nothing to
 * announce it is hidden from accessibility services, so a screen reader never
 * lands on an empty, unlabelled node (an R-11 finding of the phase 3B checks).
 */
@Composable
private fun Announcer(text: String) {
    Text(
        text = text,
        fontSize = 1.sp,
        color = Palette.Background,
        modifier =
            Modifier
                .size(1.dp)
                .clipToBounds()
                .semantics {
                    liveRegion = LiveRegionMode.Polite
                    if (text.isEmpty()) hideFromAccessibility()
                }.testTag(ElementIds.ANNOUNCER),
    )
}
