package org.matchday.live.core

import org.junit.Test
import org.matchday.live.core.support.AD_BREAK_END
import org.matchday.live.core.support.POLL_1
import org.matchday.live.core.support.POLL_CLOSE
import org.matchday.live.core.support.POLL_OPEN
import org.matchday.live.core.support.event
import org.matchday.live.core.support.flagOff
import org.matchday.live.core.support.payloadOf
import org.matchday.live.core.support.snapshot
import org.matchday.live.core.support.snapshotJson
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/*
 * R-07 (docs/adr/0015, phase 7B): overlay v2 behind overlay.v2. The flag is
 * read from the game state on every derivation (never cached), and v2's own
 * derivation of the overlay (one layer decision, its own poll rule, its own
 * player-state table) gives exactly the screen v1 gives.
 */

private fun overlayFlag(
    seq: Long,
    enabled: Any?,
): LiveEvent = event(seq, "flag_change", payloadOf("name" to OVERLAY_V2_FLAG, "enabled" to enabled))

private fun gameFrom(
    flags: Map<String, Any?>,
    vararg events: LiveEvent,
): GameState {
    var state = reduceGame(GameState.INITIAL, GameAction.ApplyPollConfigs(listOf(POLL_1)))
    state = reduceGame(state, GameAction.ApplySnapshot(snapshot(snapshotJson(flags = flags)), false))
    return reduceGame(state, GameAction.ApplyEvents(events.toList()))
}

private fun withOverlay(
    game: GameState,
    v2: Boolean,
): GameState = game.copy(flags = game.flags + (OVERLAY_V2_FLAG to v2))

class OverlayFlagTest {
    @Test
    fun `R-07 overlay version is 2 only when overlay v2 is exactly true`() {
        assertEquals(1, overlayVersion(emptyMap()))
        assertEquals(1, overlayVersion(mapOf(OVERLAY_V2_FLAG to false)))
        assertEquals(2, overlayVersion(mapOf(OVERLAY_V2_FLAG to true)))
        assertEquals(1, overlayVersion(mapOf("overlay.v3" to true, "polls.enabled" to true)), "another flag")
    }

    @Test
    fun `R-07 a malformed flag value in the snapshot means v1`() {
        for (value in listOf("true", 1, null, mapOf("on" to true), listOf(true))) {
            val game = gameFrom(mapOf("polls.enabled" to true, OVERLAY_V2_FLAG to value))
            assertEquals(1, buildUiState(ViewInput(game)).overlayVersion, "overlay.v2 = $value")
        }
    }

    @Test
    fun `R-06 the flag is read from the snapshot and every flag_change, never cached`() {
        val off = gameFrom(mapOf("polls.enabled" to true, OVERLAY_V2_FLAG to false))
        assertEquals(1, buildUiState(ViewInput(off)).overlayVersion)
        val on = reduceGame(off, GameAction.ApplyEvents(listOf(overlayFlag(1, true))))
        assertEquals(2, buildUiState(ViewInput(on)).overlayVersion)
        val back = reduceGame(on, GameAction.ApplyEvents(listOf(overlayFlag(2, false))))
        assertEquals(1, buildUiState(ViewInput(back)).overlayVersion, "the kill switch")
        // A flag_change whose value is not a boolean is ignored: the version stays.
        val malformed = reduceGame(on, GameAction.ApplyEvents(listOf(overlayFlag(3, "false"))))
        assertEquals(2, buildUiState(ViewInput(malformed)).overlayVersion)
        // A reconnect snapshot with the flag off (or without it) puts v1 back.
        val reconnect = reduceGame(on, GameAction.ApplySnapshot(snapshot(snapshotJson(run = 1, lastSeq = 3)), false))
        assertEquals(1, buildUiState(ViewInput(reconnect)).overlayVersion)
    }
}

class OverlayParityTest {
    /** Every combination of what the overlay depends on, as v1 sees it (overlay.v2 off). */
    private fun inputs(): List<ViewInput> {
        val out = mutableListOf<ViewInput>()
        val games =
            listOf(
                gameFrom(mapOf("polls.enabled" to true)), // ad playing, no poll yet
                gameFrom(mapOf("polls.enabled" to true), POLL_OPEN), // poll open behind the ad (R-01)
                gameFrom(mapOf("polls.enabled" to true), AD_BREAK_END), // no ad, no poll
                gameFrom(mapOf("polls.enabled" to true), AD_BREAK_END, POLL_OPEN),
                gameFrom(mapOf("polls.enabled" to true), POLL_OPEN, AD_BREAK_END), // reversed within the tick
                gameFrom(mapOf("polls.enabled" to true), AD_BREAK_END, POLL_OPEN, POLL_CLOSE),
                gameFrom(mapOf("polls.enabled" to true), POLL_OPEN, POLL_CLOSE), // closed behind the ad
                gameFrom(mapOf("polls.enabled" to true), AD_BREAK_END, POLL_OPEN, flagOff(3)), // the polls kill switch
                gameFrom(mapOf("polls.enabled" to true), AD_BREAK_END, POLL_OPEN).copy(pollConfigs = emptyMap()),
                GameState.INITIAL, // before the first snapshot
            )
        val tallies =
            listOf(
                emptyMap(),
                mapOf("poll-1" to PollTally("poll-1", "open", mapOf("option-a" to 1, "option-b" to 2), 3, 7)),
                mapOf("poll-1" to PollTally("poll-1", "open", mapOf("option-a" to 1, "option-c" to 1), 2, 2)),
            )
        val votes =
            listOf(
                emptyMap(),
                mapOf("poll-1" to VoteStatus.Sending("option-b", 1)),
                mapOf("poll-1" to VoteStatus.Voted("option-c")),
                mapOf("poll-1" to VoteStatus.AlreadyVoted("option-a")),
                mapOf("poll-1" to VoteStatus.AlreadyVoted("option-z")),
                mapOf("poll-1" to VoteStatus.PollClosed("option-a")),
            )
        for (game in games) {
            for (tally in tallies) {
                for (vote in votes) {
                    for (dismissed in listOf(emptySet(), setOf("poll-1"))) {
                        for (down in listOf(ConnectionStatus.CONNECTED, ConnectionStatus.RECONNECTING)) {
                            for (now in listOf(null, 0L, 2_000L, 29_999L, 45_000L)) {
                                out += ViewInput(game, tally, vote, dismissed, down, ConnectionStatus.CONNECTED, now)
                            }
                        }
                    }
                }
            }
        }
        return out
    }

    @Test
    fun `R-07 v1 and v2 give the same screen for every overlay state`() {
        val all = inputs()
        assertTrue(all.size > 3000, "the grid covers ${all.size} states")
        for (input in all) {
            val v1 = buildUiState(input.copy(game = withOverlay(input.game, false)))
            val v2 = buildUiState(input.copy(game = withOverlay(input.game, true)))
            assertEquals(1, v1.overlayVersion)
            assertEquals(2, v2.overlayVersion)
            assertEquals(v1, v2.copy(overlayVersion = 1), "v1 and v2 differ for $input")
        }
    }

    @Test
    fun `R-01 v2 never puts up the ad cover and the poll card together, and the player text follows the layer`() {
        for (input in inputs()) {
            val v2 = buildUiState(input.copy(game = withOverlay(input.game, true)))
            assertTrue(!(v2.adVisible && v2.poll != null), "both layers up for $input")
            assertEquals(if (v2.adVisible) PLAYER_AD else PLAYER_PLAYING, v2.playerState)
        }
    }

    @Test
    fun `R-07 v2 percentages round half up like v1 for every count up to 40 votes`() {
        val base = gameFrom(mapOf("polls.enabled" to true, OVERLAY_V2_FLAG to true), AD_BREAK_END, POLL_OPEN)
        for (total in 1..40) {
            for (count in 0..total) {
                val tally = mapOf("poll-1" to PollTally("poll-1", "open", mapOf("option-a" to count), total, 1))
                val v2 = buildUiState(ViewInput(base, tally)).poll!!.options.first()
                val v1 =
                    buildUiState(ViewInput(withOverlay(base, false), tally))
                        .poll!!
                        .options
                        .first()
                assertEquals(v1.percent, v2.percent, "$count of $total")
            }
        }
    }

    @Test
    fun `R-07 the layer decision - ad cover over everything, then the poll card, else nothing`() {
        val poll = buildUiState(ViewInput(gameFrom(mapOf("polls.enabled" to true), AD_BREAK_END, POLL_OPEN))).poll!!
        assertEquals(OverlayLayer.AdCover, topLayer(adBreakActive = true, poll = poll))
        assertEquals(OverlayLayer.PollCard(poll), topLayer(adBreakActive = false, poll = poll))
        assertEquals(OverlayLayer.None, topLayer(adBreakActive = false, poll = null))
        assertEquals(OverlayLayer.AdCover, topLayer(adBreakActive = true, poll = null))
    }
}
