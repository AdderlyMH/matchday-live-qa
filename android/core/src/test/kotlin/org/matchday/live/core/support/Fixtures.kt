package org.matchday.live.core.support

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.matchday.live.core.LiveEvent
import org.matchday.live.core.LiveMessage
import org.matchday.live.core.PollConfigWire
import org.matchday.live.core.PollOption
import org.matchday.live.core.Snapshot
import org.matchday.live.core.parseLiveMessage

/** Invented teams only (CLAUDE.md rule 1). */
const val HOME_NAME = "Lumen Bay Lanterns"
const val AWAY_NAME = "Ironvale Foxes"

val POLL_1 =
    PollConfigWire(
        id = "poll-1",
        question = "Who will score next?",
        options =
            listOf(
                PollOption("option-a", "Lumen Bay Lanterns"),
                PollOption("option-b", "Ironvale Foxes"),
                PollOption("option-c", "No more goals"),
            ),
        durationMs = 30000,
    )

/** An event payload from plain values. */
fun payloadOf(vararg pairs: Pair<String, Any?>): JsonObject = JsonObject(pairs.associate { (k, v) -> k to json(v) })

fun json(value: Any?): JsonElement =
    when (value) {
        null -> JsonNull
        is JsonElement -> value
        is String -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        is Boolean -> JsonPrimitive(value)
        is Map<*, *> -> JsonObject(value.entries.associate { (k, v) -> k.toString() to json(v) })
        is List<*> -> JsonArray(value.map { json(it) })
        else -> error("unsupported value $value")
    }

fun eventId(seq: Long): String = "evt-" + seq.toString().padStart(4, '0')

/** An event envelope as live-sim sends it. */
fun event(
    seq: Long,
    type: String,
    payload: JsonObject = JsonObject(emptyMap()),
    at: Long = 0,
): LiveEvent = LiveEvent(eventId(seq), seq, at, type, payload)

val AD_BREAK_END = event(1, "ad_break_end")
val POLL_OPEN = event(2, "poll_open", payloadOf("poll_id" to "poll-1"))
val POLL_CLOSE = event(3, "poll_close", payloadOf("poll_id" to "poll-1"), at = 30000)

fun goal(
    seq: Long,
    team: String,
    scorer: String? = null,
    at: Long = 0,
): LiveEvent = event(seq, "goal", if (scorer == null) payloadOf("team" to team) else payloadOf("team" to team, "scorer" to scorer), at)

fun flagOff(seq: Long): LiveEvent = event(seq, "flag_change", payloadOf("name" to "polls.enabled", "enabled" to false))

fun pollJson(
    id: String? = "poll-1",
    question: String? = POLL_1.question,
    state: String = "open",
    openedAtMs: Long? = null,
    closesAtMs: Long? = null,
    options: List<PollOption> = POLL_1.options,
): JsonObject =
    buildJsonObject {
        put("id", json(id))
        put("question", json(question))
        put("options", JsonArray(options.map { json(mapOf("id" to it.id, "label" to it.label)) }))
        put("state", state)
        put("opened_at_ms", json(openedAtMs))
        put("closes_at_ms", json(closesAtMs))
    }

val NO_POLL = pollJson(id = null, question = null, state = "none", options = emptyList())

/**
 * The VOTE-003 moment just before t+0: half time, 1-0, an ad break playing
 * since t-30000ms, no poll yet. Override any part.
 */
fun snapshotJson(
    run: Long = 1,
    virtualMs: Long = 0,
    lastSeq: Long = 0,
    period: String = "half_time",
    matchClockMs: Long = 2_700_000,
    home: Int = 1,
    away: Int = 0,
    adActive: Boolean = true,
    poll: JsonObject = NO_POLL,
    flags: Map<String, Any?> = mapOf("polls.enabled" to true),
): JsonObject =
    buildJsonObject {
        put("run", run)
        put("virtual_ms", virtualMs)
        put("last_seq", lastSeq)
        put(
            "match",
            json(
                mapOf(
                    "home" to mapOf("id" to "lumen-bay", "name" to HOME_NAME, "short_name" to "LBL"),
                    "away" to mapOf("id" to "ironvale", "name" to AWAY_NAME, "short_name" to "IVF"),
                    "score" to mapOf("home" to home, "away" to away),
                    "period" to period,
                    "match_clock_ms" to matchClockMs,
                ),
            ),
        )
        put("ad_break", json(mapOf("active" to adActive, "started_at_ms" to if (adActive) -30000 else null)))
        put("poll", poll)
        put("flags", json(flags))
    }

/** The parsed form of [snapshotJson]. */
fun snapshot(json: JsonObject = snapshotJson()): Snapshot = (parseLiveMessage(Msg.snapshot(json)) as LiveMessage.SnapshotMessage).snapshot

object Msg {
    fun snapshot(
        snapshot: JsonObject = snapshotJson(),
        reset: Boolean = false,
    ): String =
        buildJsonObject {
            put("type", "snapshot")
            if (reset) put("reset", true)
            put("snapshot", snapshot)
        }.toString()

    fun resumed(
        fromSeq: Long,
        run: Long = 1,
    ): String = """{"type":"resumed","from_seq":$fromSeq,"run":$run}"""

    fun event(e: LiveEvent): String =
        buildJsonObject {
            put("type", "event")
            put("event", Json.encodeToJsonElement(e))
        }.toString()
}

object VoteMsg {
    fun tallyJson(
        pollId: String = "poll-1",
        state: String = "open",
        counts: Map<String, Int> = mapOf("option-a" to 1),
        total: Int = counts.values.sum(),
        version: Long = 1,
    ): JsonObject = json(mapOf("poll_id" to pollId, "state" to state, "counts" to counts, "total" to total, "version" to version)) as JsonObject

    fun tallySnapshot(vararg polls: JsonObject): String = """{"type":"tally_snapshot","polls":${JsonArray(polls.toList())}}"""

    fun pollState(
        pollId: String,
        state: String,
        version: Long = 0,
    ): String = """{"type":"poll_state","poll_id":"$pollId","state":"$state","version":$version}"""

    fun tally(
        pollId: String,
        counts: Map<String, Int>,
        version: Long,
        final: Boolean = false,
    ): String =
        json(
            mapOf("type" to "tally", "poll_id" to pollId, "counts" to counts, "total" to counts.values.sum(), "version" to version) +
                (if (final) mapOf("final" to true) else emptyMap()),
        ).toString()
}

fun pollsJson(vararg polls: PollConfigWire): String = """{"polls":${Json.encodeToJsonElement(polls.toList())}}"""

fun accepted(
    optionId: String,
    pollId: String = "poll-1",
    memberId: String = "member-a",
): String = """{"vote_id":"vote-1","poll_id":"$pollId","member_id":"$memberId","option_id":"$optionId","accepted_at_seq":2}"""
