package org.matchday.live.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/*
 * Everything the client receives: live-sim WebSocket messages and HTTP
 * responses, vote-service WebSocket messages and vote responses.
 *
 * Parsing is loose on purpose (risk R-08): unknown fields are dropped, unknown
 * message types and event types are ignored, and nothing here ever throws. A
 * message that cannot be read is null, and the caller skips it.
 */

internal val wireJson =
    Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        isLenient = false
    }

private fun parseElement(text: String): JsonElement? =
    try {
        wireJson.parseToJsonElement(text)
    } catch (_: IllegalArgumentException) {
        null // SerializationException is an IllegalArgumentException
    }

private fun <T> decodeOrNull(
    serializer: KSerializer<T>,
    element: JsonElement,
): T? =
    try {
        wireJson.decodeFromJsonElement(serializer, element)
    } catch (_: IllegalArgumentException) {
        null
    }

private fun JsonElement.typeField(): String? =
    (this as? JsonObject)?.get("type")?.let {
        (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content
    }

// ---------------------------------------------------------------- shared

@Serializable
data class PollOption(
    val id: String,
    val label: String,
)

@Serializable
data class Team(
    val id: String,
    val name: String,
    @SerialName("short_name") val shortName: String,
)

// ---------------------------------------------------------------- live-sim WebSocket

/** An event envelope. [type] is any string: unknown types still carry a seq the client must count. */
@Serializable
data class LiveEvent(
    val id: String,
    val seq: Long,
    val at: Long,
    val type: String,
    val payload: JsonObject = JsonObject(emptyMap()),
) {
    internal fun isValid() = seq >= 1
}

@Serializable
data class Score(
    val home: Int,
    val away: Int,
)

@Serializable
data class SnapshotMatch(
    val home: Team,
    val away: Team,
    val score: Score,
    /** Known: pre_match, first_half, half_time, second_half, full_time. New values are shown as they are. */
    val period: String,
    @SerialName("match_clock_ms") val matchClockMs: Long,
)

@Serializable
data class SnapshotAdBreak(
    val active: Boolean,
    @SerialName("started_at_ms") val startedAtMs: Long? = null,
)

@Serializable
data class SnapshotPoll(
    val id: String? = null,
    val question: String? = null,
    val options: List<PollOption>,
    /** Known: none, open, closed. */
    val state: String,
    @SerialName("opened_at_ms") val openedAtMs: Long? = null,
    @SerialName("closes_at_ms") val closesAtMs: Long? = null,
)

@Serializable
private data class SnapshotWire(
    val run: Long,
    @SerialName("virtual_ms") val virtualMs: Long,
    @SerialName("last_seq") val lastSeq: Long,
    val match: SnapshotMatch,
    @SerialName("ad_break") val adBreak: SnapshotAdBreak,
    val poll: SnapshotPoll,
    val flags: JsonObject = JsonObject(emptyMap()),
)

data class Snapshot(
    val run: Long,
    val virtualMs: Long,
    val lastSeq: Long,
    val match: SnapshotMatch,
    val adBreak: SnapshotAdBreak,
    val poll: SnapshotPoll,
    /** Only boolean flags: a flag with a new value type does not break the snapshot. */
    val flags: Map<String, Boolean> = emptyMap(),
)

private fun SnapshotWire.toSnapshot(): Snapshot? {
    val valid = run >= 1 && lastSeq >= 0 && match.score.home >= 0 && match.score.away >= 0
    if (!valid) return null
    val booleans =
        flags.mapNotNull { (name, value) ->
            (value as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull?.let {
                name to
                    it
            }
        }
    return Snapshot(run, virtualMs, lastSeq, match, adBreak, poll, booleans.toMap())
}

sealed interface LiveMessage {
    data class SnapshotMessage(
        val snapshot: Snapshot,
        val reset: Boolean = false,
    ) : LiveMessage

    data class Resumed(
        val fromSeq: Long,
        val run: Long,
    ) : LiveMessage

    data class Event(
        val event: LiveEvent,
    ) : LiveMessage
}

@Serializable
private data class SnapshotMessageWire(
    val snapshot: SnapshotWire,
    val reset: Boolean = false,
)

@Serializable
private data class ResumedWire(
    @SerialName("from_seq") val fromSeq: Long,
    val run: Long,
)

@Serializable
private data class EventMessageWire(
    val event: LiveEvent,
)

/** Parses one live-sim message (JSON text). Unknown or broken messages are null. */
fun parseLiveMessage(text: String): LiveMessage? {
    val element = parseElement(text) ?: return null
    return when (element.typeField()) {
        "snapshot" -> {
            decodeOrNull(SnapshotMessageWire.serializer(), element)?.let { wire ->
                wire.snapshot.toSnapshot()?.let { LiveMessage.SnapshotMessage(it, wire.reset) }
            }
        }

        "resumed" -> {
            decodeOrNull(ResumedWire.serializer(), element)
                ?.takeIf { it.fromSeq >= 0 && it.run >= 1 }
                ?.let { LiveMessage.Resumed(it.fromSeq, it.run) }
        }

        "event" -> {
            decodeOrNull(EventMessageWire.serializer(), element)
                ?.event
                ?.takeIf { it.isValid() }
                ?.let { LiveMessage.Event(it) }
        }

        else -> {
            null
        }
    }
}

// ---------------------------------------------------------------- known event types

enum class Side { HOME, AWAY }

/** An event of a type the client applies, with its payload typed. */
sealed interface KnownEvent {
    val event: LiveEvent

    data class MatchStart(
        override val event: LiveEvent,
    ) : KnownEvent

    data class HalfTime(
        override val event: LiveEvent,
    ) : KnownEvent

    data class MatchResume(
        override val event: LiveEvent,
    ) : KnownEvent

    data class MatchEnd(
        override val event: LiveEvent,
    ) : KnownEvent

    data class AdBreakStart(
        override val event: LiveEvent,
    ) : KnownEvent

    data class AdBreakEnd(
        override val event: LiveEvent,
    ) : KnownEvent

    data class Goal(
        override val event: LiveEvent,
        val team: Side,
        val scorer: String?,
    ) : KnownEvent

    data class PollOpen(
        override val event: LiveEvent,
        val pollId: String,
    ) : KnownEvent

    data class PollClose(
        override val event: LiveEvent,
        val pollId: String,
    ) : KnownEvent

    data class FlagChange(
        override val event: LiveEvent,
        val name: String,
        val enabled: Boolean,
    ) : KnownEvent
}

private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonObject.boolean(key: String): Boolean? =
    (this[key] as? JsonPrimitive)
        ?.takeIf {
            !it.isString
        }?.booleanOrNull

/** Types an event the client knows how to apply; null for unknown types or bad payloads (R-08). */
fun toKnownEvent(event: LiveEvent): KnownEvent? {
    val p = event.payload
    return when (event.type) {
        "match_start" -> {
            KnownEvent.MatchStart(event)
        }

        "half_time" -> {
            KnownEvent.HalfTime(event)
        }

        "match_resume" -> {
            KnownEvent.MatchResume(event)
        }

        "match_end" -> {
            KnownEvent.MatchEnd(event)
        }

        "ad_break_start" -> {
            KnownEvent.AdBreakStart(event)
        }

        "ad_break_end" -> {
            KnownEvent.AdBreakEnd(event)
        }

        "goal" -> {
            val team =
                when (p.string("team")) {
                    "home" -> Side.HOME
                    "away" -> Side.AWAY
                    else -> return null
                }
            val scorer = p["scorer"]
            if (scorer != null && (scorer as? JsonPrimitive)?.isString != true) return null
            KnownEvent.Goal(event, team, p.string("scorer"))
        }

        "poll_open" -> {
            p.string("poll_id")?.let { KnownEvent.PollOpen(event, it) }
        }

        "poll_close" -> {
            p.string("poll_id")?.let { KnownEvent.PollClose(event, it) }
        }

        "flag_change" -> {
            val name = p.string("name") ?: return null
            val enabled = p.boolean("enabled") ?: return null
            KnownEvent.FlagChange(event, name, enabled)
        }

        else -> {
            null
        }
    }
}

// ---------------------------------------------------------------- live-sim HTTP

@Serializable
data class PollConfigWire(
    val id: String,
    val question: String,
    val options: List<PollOption>,
    @SerialName("duration_ms") val durationMs: Long,
)

/** `GET /polls`. A poll that does not parse is left out; a body that is not a list is null. */
fun parsePollsResponse(text: String?): List<PollConfigWire>? {
    val element = text?.let(::parseElement) as? JsonObject ?: return null
    val list = element["polls"] as? JsonArray ?: return null
    return list.mapNotNull { item ->
        decodeOrNull(PollConfigWire.serializer(), item)?.takeIf { it.options.isNotEmpty() && it.durationMs > 0 }
    }
}

@Serializable
data class TimeResponse(
    @SerialName("virtual_ms") val virtualMs: Long,
    val running: Boolean,
    val mode: String,
)

/** `GET /time`. */
fun parseTimeResponse(text: String?): TimeResponse? {
    val element = text?.let(::parseElement) ?: return null
    return decodeOrNull(TimeResponse.serializer(), element)
}

// ---------------------------------------------------------------- vote-service

@Serializable
data class PollTallyWire(
    @SerialName("poll_id") val pollId: String,
    val state: String,
    val counts: Map<String, Int>,
    val total: Int,
    val version: Long,
) {
    internal fun isValid() = total >= 0 && version >= 0 && counts.values.all { it >= 0 }
}

sealed interface VoteMessage {
    data class TallySnapshot(
        val polls: List<PollTallyWire>,
    ) : VoteMessage

    data class PollState(
        val pollId: String,
        val state: String,
        val version: Long,
    ) : VoteMessage

    data class Tally(
        val pollId: String,
        val counts: Map<String, Int>,
        val total: Int,
        val version: Long,
        val final: Boolean? = null,
    ) : VoteMessage
}

@Serializable
private data class TallySnapshotWire(
    val polls: List<PollTallyWire>,
)

@Serializable
private data class PollStateWire(
    @SerialName("poll_id") val pollId: String,
    val state: String,
    val version: Long,
)

@Serializable
private data class TallyWire(
    @SerialName("poll_id") val pollId: String,
    val counts: Map<String, Int>,
    val total: Int,
    val version: Long,
    val final: Boolean? = null,
)

/** Parses one vote-service message (JSON text). Unknown or broken messages are null. */
fun parseVoteMessage(text: String): VoteMessage? {
    val element = parseElement(text) ?: return null
    return when (element.typeField()) {
        "tally_snapshot" -> {
            decodeOrNull(TallySnapshotWire.serializer(), element)
                ?.takeIf { wire -> wire.polls.all { it.isValid() } }
                ?.let { VoteMessage.TallySnapshot(it.polls) }
        }

        "poll_state" -> {
            decodeOrNull(PollStateWire.serializer(), element)
                ?.takeIf { it.version >= 0 }
                ?.let { VoteMessage.PollState(it.pollId, it.state, it.version) }
        }

        "tally" -> {
            decodeOrNull(TallyWire.serializer(), element)
                ?.takeIf { it.total >= 0 && it.version >= 0 && it.counts.values.all { c -> c >= 0 } }
                ?.let { VoteMessage.Tally(it.pollId, it.counts, it.total, it.version, it.final) }
        }

        else -> {
            null
        }
    }
}

@Serializable
data class VoteAccepted(
    @SerialName("vote_id") val voteId: String,
    @SerialName("poll_id") val pollId: String,
    @SerialName("member_id") val memberId: String,
    @SerialName("option_id") val optionId: String,
    @SerialName("accepted_at_seq") val acceptedAtSeq: Long,
)

/** 201 and the 200 idempotent replay of `POST /polls/:id/votes`. */
fun parseVoteAccepted(text: String?): VoteAccepted? {
    val element = text?.let(::parseElement) ?: return null
    return decodeOrNull(VoteAccepted.serializer(), element)?.takeIf { it.acceptedAtSeq >= 0 }
}

@Serializable
data class ErrorBody(
    val error: String,
    @SerialName("option_id") val optionId: String? = null,
)

/** Every vote-service error: `{ error, option_id? }`. */
fun parseErrorBody(text: String?): ErrorBody? {
    val element = text?.let(::parseElement) ?: return null
    return decodeOrNull(ErrorBody.serializer(), element)
}
