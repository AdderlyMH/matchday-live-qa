package org.matchday.live.ui

import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.SemanticsPropertyReceiver

/**
 * Which overlay draws the screen, on app-root: 1 (classic) or 2 (overlay.v2).
 * A custom semantics key: tests read it from the semantics tree, accessibility
 * services never see it (the Android form of tv-web's data-overlay-version,
 * allowed difference AD-003 in test-plan/parity/allowed-differences.yaml).
 */
val OverlayVersionKey = SemanticsPropertyKey<Int>("MatchdayOverlayVersion")

var SemanticsPropertyReceiver.overlayVersion by OverlayVersionKey
