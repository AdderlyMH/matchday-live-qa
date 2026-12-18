package org.matchday.live.testkit

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put

enum class Arrival(
    val wire: String,
) {
    AS_EMITTED("as_emitted"),
    REVERSED_WITHIN_TICK("reversed_within_tick"),
}

enum class FailMode(
    val wire: String,
) {
    ERROR_BEFORE_COMMIT("error_before_commit"),
    DROP_RESPONSE_AFTER_COMMIT("drop_response_after_commit"),
}

data class Emitted(
    val id: String,
    val seq: Long,
    val type: String,
)

data class Vote(
    val voteId: String,
    val idempotencyKey: String,
    val pollId: String,
    val memberId: String,
    val optionId: String,
)

data class PollTotals(
    val state: String,
    val counts: Map<String, Int>,
    val total: Int,
)

/**
 * The live-sim and vote-service control APIs, called directly (never through
 * the network switch, so cutting the member's network never cuts the test's
 * own control). A port of tv-web's e2e StackClient. The last
 * [CALL_LOG_SIZE] calls are kept for the failure artifacts.
 */
class StackClient(
    private val liveSimUrl: String,
    private val voteUrl: String,
) {
    private val log = ArrayDeque<ControlCall>()
    private val http =
        Http { entry ->
            synchronized(log) {
                log.addLast(entry)
                if (log.size > CALL_LOG_SIZE) log.removeFirst()
            }
        }
    private val json = Json { ignoreUnknownKeys = true }

    /** The last calls, oldest first. */
    fun calls(): List<ControlCall> = synchronized(log) { log.toList() }

    private fun obj(text: String): JsonObject = json.parseToJsonElement(text).jsonObject

    /**
     * Loads a live-sim scenario: a new run, rewound to just before t+0. Returns
     * the run id. [flags] override the scenario's flags at load (each must be
     * declared by the scenario): a parity run starts with overlay.v2 on without
     * a flag_change, so every seq is the same as in the default run (R-07).
     */
    fun load(
        scenario: String,
        flags: Map<String, Boolean> = emptyMap(),
    ): Long {
        val body =
            buildJsonObject {
                put("scenario", scenario)
                if (flags.isNotEmpty()) put("flags", buildJsonObject { flags.forEach { (name, on) -> put(name, on) } })
            }.toString()
        val answer = obj(http.call("POST", "$liveSimUrl/control/load", body))
        return answer
            .getValue("snapshot")
            .jsonObject
            .getValue("run")
            .jsonPrimitive.long
    }

    /** Moves live-sim's virtual clock forward by [ms] (a delta); returns what it emitted. */
    fun advance(
        ms: Long,
        arrival: Arrival = Arrival.AS_EMITTED,
    ): List<Emitted> {
        val body =
            buildJsonObject {
                put("ms", ms)
                put("arrival", arrival.wire)
            }.toString()
        val answer = obj(http.call("POST", "$liveSimUrl/control/advance", body))
        return answer.getValue("emitted").jsonArray.map {
            val e = it.jsonObject
            Emitted(e.string("id"), e.getValue("seq").jsonPrimitive.long, e.string("type"))
        }
    }

    /** Waits (server side, bounded) until vote-service has applied [seq] of run [minRun] or later. Returns the applied seq. */
    fun waitForSeq(
        seq: Long,
        minRun: Long,
        timeoutMs: Int = 10_000,
    ): Long {
        val body =
            buildJsonObject {
                put("seq", seq)
                put("min_run", minRun)
                put("timeout_ms", timeoutMs)
            }.toString()
        return obj(http.call("POST", "$voteUrl/control/wait-for-seq", body)).getValue("applied_seq").jsonPrimitive.long
    }

    fun injectDisconnect() {
        http.call("POST", "$liveSimUrl/control/inject/disconnect")
    }

    fun injectDuplicate(eventId: String) {
        http.call(
            "POST",
            "$liveSimUrl/control/inject/duplicate",
            buildJsonObject { put("event_id", eventId) }.toString(),
        )
    }

    /** Changes a flag: live-sim emits a flag_change at the current virtual time. Returns its seq. */
    fun setFlag(
        name: String,
        enabled: Boolean,
    ): Long {
        val answer =
            obj(
                http.call(
                    "PUT",
                    "$liveSimUrl/control/flags/$name",
                    buildJsonObject { put("enabled", enabled) }.toString(),
                ),
            )
        return answer
            .getValue("event")
            .jsonObject
            .getValue("seq")
            .jsonPrimitive.long
    }

    fun failNext(
        count: Int,
        mode: FailMode,
    ) {
        val body =
            buildJsonObject {
                put("count", count)
                put("mode", mode.wire)
            }.toString()
        http.call("POST", "$voteUrl/control/fail-next", body)
    }

    /** Every vote vote-service accepted. */
    fun votes(): List<Vote> =
        obj(http.call("GET", "$voteUrl/control/votes")).getValue("votes").jsonArray.map {
            val v = it.jsonObject
            Vote(
                v.string("vote_id"),
                v.string("idempotency_key"),
                v.string("poll_id"),
                v.string("member_id"),
                v.string("option_id"),
            )
        }

    fun poll(id: String): PollTotals {
        val p = obj(http.call("GET", "$voteUrl/polls/$id"))
        val counts = p.getValue("counts").jsonObject.mapValues { it.value.jsonPrimitive.int }
        return PollTotals(p.string("state"), counts, p.getValue("total").jsonPrimitive.int)
    }

    /** The poll's tally version at vote-service (the parity trace waits until the app received it). */
    fun tallyVersion(id: String): Long =
        obj(http.call("GET", "$voteUrl/polls/$id")).getValue("version").jsonPrimitive.long

    private fun JsonObject.string(key: String): String = (getValue(key) as JsonPrimitive).content

    companion object {
        const val CALL_LOG_SIZE = 50
    }
}
