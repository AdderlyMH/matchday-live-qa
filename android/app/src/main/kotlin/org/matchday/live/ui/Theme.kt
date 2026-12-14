package org.matchday.live.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/**
 * One dark scheme. Every text/background pair used on screen meets WCAG AA
 * (4.5:1 for normal text); the ratios are in docs/adr/0007-android-client.md.
 */
object Palette {
    val Background = Color(0xFF0B1320)
    val Surface = Color(0xFF16213A)
    val Player = Color(0xFF05080F)
    val Text = Color(0xFFFFFFFF)
    val TextMuted = Color(0xFFC9D3E3)
    val Accent = Color(0xFFF2C14E)
    val OnAccent = Color(0xFF1A1A1A)
    val Banner = Color(0xFF8A1C1C)
    val FocusRing = Color(0xFF4FD1FF)
    val Chosen = Color(0xFF2E7D4F)
}

@Composable
fun MatchdayTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme =
            darkColorScheme(
                primary = Palette.Accent,
                onPrimary = Palette.OnAccent,
                background = Palette.Background,
                onBackground = Palette.Text,
                surface = Palette.Surface,
                onSurface = Palette.Text,
            ),
        content = content,
    )
}
