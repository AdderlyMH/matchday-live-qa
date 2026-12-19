package org.matchday.live.testkit

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URI
import java.net.URLDecoder

/*
 * The parity trace (phase 7B, R-07, docs/adr/0015), Android side: the model of
 * test-plan/parity/src/trace.ts (format 1) and the normalisation every run
 * needs, plain Kotlin so it is unit-tested on the JVM. The instrumented
 * harness (app/src/androidTest/.../harness/ParityTracer.kt) fills it from the
 * Compose semantics tree, the frame recorder and the app's OkHttp client.
 */

const val TRACE_FORMAT = 1

data class TraceElement(
    /** The node's role ("button"), "text" for a text node, "node" otherwise. */
    val tag: String,
    /** The nearest ancestor with a shared id, then the tag of each node between ("poll-panel>node"). */
    val path: String,
    val visible: Boolean,
    /** Its own text, a descendant with a shared id written {id}. */
    val text: String,
    /** What TalkBack or the D-pad see: role, heading, live region, click, focus, state, disabled... */
    val attrs: Map<String, String>,
)

data class TraceRequest(
    val method: String,
    val path: String,
    val query: Map<String, String>,
    val headers: Map<String, String>,
    val body: JsonElement,
)

data class TraceConnection(
    val path: String,
    val since: String?,
    val run: String?,
)

data class TraceStep(
    val index: Int,
    val label: String,
    val overlayVersion: String?,
    val order: List<String>,
    val elements: Map<String, TraceElement>,
    val focus: String?,
    val focusPath: List<String?>,
    val announcer: String?,
    val announced: List<String>,
    /** New frame-invariant violations during the step, by code. */
    val invariants: Map<String, Int>,
    val requests: List<TraceRequest>,
    val connections: List<TraceConnection>,
)

data class Trace(
    val platform: String,
    val scenario: String,
    /** a or b for order: both scenarios, null otherwise. */
    val variant: String?,
    /** v1 or v2: the overlay the run started with. */
    val overlay: String,
    val test: String,
    val steps: List<TraceStep>,
) {
    /** <scenario>[-<variant>].<overlay>.json, the name test-plan/parity pairs on. */
    val fileName: String get() = "${variant?.let { "$scenario-$it" } ?: scenario}.$overlay.json"

    fun toJson(): String = Json.encodeToString(JsonElement.serializer(), traceJson(this))
}

val INVARIANT_CODES = listOf("I1", "I2", "I3", "I4")

/** Counts violations ("frame 12: I1 ad-overlay and ...") by invariant code; every code is present. */
fun countInvariants(violations: List<String>): Map<String, Int> {
    val codes = violations.mapNotNull { Regex("""\b(I[1-4])\b""").find(it)?.value }
    return INVARIANT_CODES.associateWith { code -> codes.count { it == code } }
}

/** The texts the announcer showed during a step that were new, in order: [before] is its text when the step began. */
fun newAnnouncements(
    before: String?,
    seen: List<String>,
): List<String> {
    val out = mutableListOf<String>()
    var last = before
    for (text in seen) {
        if (text != last && text.isNotEmpty()) out += text
        last = text
    }
    return out
}

/** Repeats collapsed: [a, a, b, a] becomes [a, b, a]. */
fun <T> collapseRepeats(values: List<T>): List<T> = values.filterIndexed { i, v -> i == 0 || values[i - 1] != v }

/**
 * Turns the app's requests into trace entries: the service named by its base
 * URL (live-sim "/live-sim", vote-service "/vote", as in tv-web's traces), query
 * keys sorted, only the headers that matter, Idempotency-Key values as <key-N>
 * (N counts distinct keys in order of first use, so a retry with the same key
 * and a new key are told apart), the session's run as <run>. GET
 * /live-sim/time is left out: the app reads it every second, so its count per
 * step depends on wall time, not on the overlay (test-plan/parity/README.md).
 */
class RequestNormaliser(
    private val liveBase: String,
    private val voteBase: String,
    private val run: Long,
) {
    private val keys = LinkedHashMap<String, String>()

    private fun origin(url: String): String = URI(url).let { "${it.host}:${it.port}" }

    private fun servicePath(url: String): String? {
        val uri = URI(url)
        return when ("${uri.host}:${uri.port}") {
            origin(liveBase) -> "/live-sim${uri.rawPath}"
            origin(voteBase) -> "/vote${uri.rawPath}"
            else -> null
        }
    }

    private fun query(url: String): Map<String, String> =
        URI(url)
            .rawQuery
            ?.split('&')
            ?.filter { it.isNotEmpty() }
            ?.associate { part ->
                val name = URLDecoder.decode(part.substringBefore('='), Charsets.UTF_8)
                name to URLDecoder.decode(part.substringAfter('=', ""), Charsets.UTF_8)
            }?.toSortedMap()
            .orEmpty()

    /** null when the request is not to a service, or is the periodic GET /live-sim/time. */
    fun request(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: String?,
    ): TraceRequest? {
        val path = servicePath(url) ?: return null
        if (method == "GET" && path == "/live-sim/time") return null
        val kept =
            headers
                .mapKeys { it.key.lowercase() }
                .filterKeys { it in KEPT_HEADERS }
                .mapValues { (name, value) -> if (name == "idempotency-key") key(value) else value }
                .toSortedMap()
        return TraceRequest(method, path, query(url), kept, parseBody(body))
    }

    /** A WebSocket the app opened: its path and resume parameters. */
    fun connection(url: String): TraceConnection? {
        val http = url.replaceFirst(Regex("^ws"), "http")
        val path = servicePath(http) ?: return null
        val q = query(http)
        val run = q["run"]?.let { if (it == this.run.toString()) "<run>" else "<other-run>" }
        return TraceConnection(path, q["since"], run)
    }

    private fun key(value: String): String = keys.getOrPut(value) { "<key-${keys.size + 1}>" }

    private fun parseBody(body: String?): JsonElement {
        if (body.isNullOrEmpty()) return JsonNull
        return runCatching { Json.parseToJsonElement(body) }.getOrElse { JsonPrimitive(body) }
    }

    companion object {
        val KEPT_HEADERS = setOf("content-type", "idempotency-key", "accept", "authorization")
    }
}

/** Requests within a step in a canonical order (their JSON, keys sorted). */
fun sortRequests(requests: List<TraceRequest>): List<TraceRequest> = requests.sortedBy { stable(requestJson(it)) }

private fun stable(e: JsonElement): String =
    when (e) {
        is JsonObject -> {
            e.entries.sortedBy { it.key }.joinToString(
                ",",
                "{",
                "}",
            ) { "\"${it.key}\":${stable(it.value)}" }
        }

        is JsonArray -> {
            e.joinToString(",", "[", "]") { stable(it) }
        }

        else -> {
            e.toString()
        }
    }

private fun str(value: String?): JsonElement = value?.let(::JsonPrimitive) ?: JsonNull

private fun strings(map: Map<String, String>) = JsonObject(map.mapValues { JsonPrimitive(it.value) })

private fun requestJson(r: TraceRequest) =
    JsonObject(
        mapOf(
            "method" to JsonPrimitive(r.method),
            "path" to JsonPrimitive(r.path),
            "query" to strings(r.query),
            "headers" to strings(r.headers),
            "body" to r.body,
        ),
    )

private fun stepJson(s: TraceStep) =
    JsonObject(
        mapOf(
            "index" to JsonPrimitive(s.index),
            "label" to JsonPrimitive(s.label),
            "overlayVersion" to str(s.overlayVersion),
            "order" to JsonArray(s.order.map(::JsonPrimitive)),
            "elements" to
                JsonObject(
                    s.elements.mapValues { (_, e) ->
                        JsonObject(
                            mapOf(
                                "tag" to JsonPrimitive(e.tag),
                                "path" to JsonPrimitive(e.path),
                                "visible" to JsonPrimitive(e.visible),
                                "text" to JsonPrimitive(e.text),
                                "attrs" to strings(e.attrs),
                            ),
                        )
                    },
                ),
            "focus" to str(s.focus),
            "focusPath" to JsonArray(s.focusPath.map(::str)),
            "announcer" to str(s.announcer),
            "announced" to JsonArray(s.announced.map(::JsonPrimitive)),
            "invariants" to JsonObject(INVARIANT_CODES.associateWith { JsonPrimitive(s.invariants[it] ?: 0) }),
            "requests" to JsonArray(s.requests.map(::requestJson)),
            "connections" to
                JsonArray(
                    s.connections.map { c ->
                        JsonObject(mapOf("path" to JsonPrimitive(c.path), "since" to str(c.since), "run" to str(c.run)))
                    },
                ),
        ),
    )

private fun traceJson(t: Trace) =
    JsonObject(
        mapOf(
            "format" to JsonPrimitive(TRACE_FORMAT),
            "platform" to JsonPrimitive(t.platform),
            "scenario" to JsonPrimitive(t.scenario),
            "variant" to str(t.variant),
            "overlay" to JsonPrimitive(t.overlay),
            "test" to JsonPrimitive(t.test),
            "steps" to JsonArray(t.steps.map(::stepJson)),
        ),
    )
