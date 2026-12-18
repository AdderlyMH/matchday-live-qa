package org.matchday.live.e2e.harness

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.isRoot
import androidx.test.services.storage.TestStorage
import okhttp3.Interceptor
import org.matchday.live.core.ElementIds
import org.matchday.live.testkit.RequestNormaliser
import org.matchday.live.testkit.Trace
import org.matchday.live.testkit.TraceConnection
import org.matchday.live.testkit.TraceElement
import org.matchday.live.testkit.TraceRequest
import org.matchday.live.testkit.TraceStep
import org.matchday.live.testkit.collapseRepeats
import org.matchday.live.testkit.countInvariants
import org.matchday.live.testkit.newAnnouncements
import org.matchday.live.testkit.sortRequests
import org.matchday.live.ui.OverlayVersionKey

/** The overlay a run starts with (test-plan/FORMAT.md, "Parity runs"). */
enum class Overlay(
    val wire: String,
    /** live-sim flags set at load: none for v1 (the scenario declares overlay.v2 false). */
    val flags: Map<String, Boolean>,
) {
    V1("v1", emptyMap()),
    V2("v2", mapOf("overlay.v2" to true)),
}

/** A run that writes a parity trace: [scenario] (VOTE-003) and its arrival variant (a, b or null). */
data class Traced(
    val scenario: String,
    val variant: String? = null,
)

/**
 * Every request and WebSocket the app opens, from inside its OkHttp client
 * (the first application interceptor, so a held vote request counts when the
 * app sends it), and the virtual time of each GET /time answer (the settle
 * condition). Passive: it never changes a request.
 */
class RequestTap {
    @Volatile
    var listener: ((method: String, url: String, headers: Map<String, String>, body: String?) -> Unit)? = null

    @Volatile
    var lastTimeAnswerMs: Long? = null
        private set

    val interceptor =
        Interceptor { chain ->
            val request = chain.request()
            val headers =
                request.headers
                    .toMultimap()
                    .mapValues { it.value.joinToString(",") }
                    .toMutableMap()
            request.body?.contentType()?.let { headers["Content-Type"] = it.toString() }
            val body = request.body?.let { okio.Buffer().also { buffer -> it.writeTo(buffer) }.readUtf8() }
            listener?.invoke(request.method, request.url.toString(), headers, body)
            val response = chain.proceed(request)
            if (request.method == "GET" && request.url.encodedPath == "/time") {
                Regex(""""virtual_ms"\s*:\s*(-?\d+)""")
                    .find(response.peekBody(4096).string())
                    ?.let { lastTimeAnswerMs = it.groupValues[1].toLong() }
            }
            response
        }

    fun reset() {
        listener = null
        lastTimeAnswerMs = null
    }
}

/**
 * Records one parity trace (test-plan/parity/README.md, format 1) for one run:
 * a step per action (launch, clock advance, flag change, tap, key, Back),
 * closed just before the next action, after the app has SETTLED on what the
 * services say - it received live-sim's latest seq, its last GET /time answer
 * is the current virtual time (so countdown and clock are final), it received
 * vote-service's latest tally version of poll-1 - then two more frames. Every
 * wait is a condition (compose.waitUntil), bounded by Env.WAIT_MS.
 * The trace goes to TestStorage parity/<scenario>[-<variant>].<v1|v2>.json;
 * AGP pulls it and run-instrumented.mjs copies it to reports/parity/android/.
 */
class ParityTracer(
    private val rule: MatchdayRule,
    private val traced: Traced,
    private val overlay: Overlay,
    private val testName: String,
    run: Long,
) {
    private val normaliser = RequestNormaliser(Env.APP_LIVE_URL, Env.APP_VOTE_URL, run)
    private val lock = Any()
    private val requests = mutableListOf<TraceRequest>()
    private val connections = mutableListOf<TraceConnection>()
    private val steps = mutableListOf<TraceStep>()
    private var label: String? = null
    private var fromFrame = 0L
    private var fromViolations = 0
    private var focusBefore: String? = null
    private var announcerBefore: String? = null

    /** The latest live-sim seq the session emitted: the app has settled once it received it. */
    @Volatile
    var lastSeq = 0L

    /** live-sim's virtual time now (t+N ms). */
    @Volatile
    var virtualNow = 0L

    fun onRequest(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: String?,
    ) {
        val upgrade = headers.entries.any { it.key.equals("Upgrade", ignoreCase = true) && it.value == "websocket" }
        synchronized(lock) {
            if (upgrade) {
                normaliser.connection(url)?.let { connections += it }
            } else {
                normaliser.request(method, url, headers, body)?.let { requests += it }
            }
        }
    }

    /** Closes the open step (if any) and opens a new one for [action]. */
    fun step(action: String) {
        if (label != null) close(settle = true)
        val states = rule.recorder.states()
        label = action
        fromFrame = rule.recorder.framesSampled()
        fromViolations = rule.recorder.violations().size
        focusBefore = states.lastOrNull()?.focused
        announcerBefore = states.lastOrNull()?.announcer
    }

    /** The requests and WebSockets of the open step so far (PARITY-001: a flip sends none). */
    fun pending(): Pair<List<TraceRequest>, List<TraceConnection>> =
        synchronized(lock) {
            requests.toList() to
                connections.toList()
        }

    /** Names the open step once its action is known (an advance names what it emitted). */
    fun describe(action: String) {
        label = action
    }

    /** Closes the last step and builds the trace. After a failure the step is captured as it is, without settling. */
    fun finish(failed: Boolean): Trace {
        if (label != null) close(settle = !failed)
        return Trace("android", traced.scenario, traced.variant, overlay.wire, testName, steps.toList())
    }

    /** Writes [trace] to TestStorage under parity/ (or under [name] there). */
    fun write(
        trace: Trace,
        name: String = trace.fileName,
    ) {
        TestStorage().openOutputFile("parity/$name").use { it.write(trace.toJson().toByteArray()) }
        StepLog.i("parity trace parity/$name: ${trace.steps.size} steps")
    }

    private fun close(settle: Boolean) {
        if (settle) settle()
        val frames = rule.recorder.states().filter { it.frame > fromFrame }
        val captured = capture()
        val (newRequests, newConnections) =
            synchronized(lock) {
                (requests.toList() to connections.toList()).also {
                    requests.clear()
                    connections.clear()
                }
            }
        steps +=
            TraceStep(
                index = steps.size,
                label = label!!,
                overlayVersion = captured.overlayVersion,
                order = captured.order,
                elements = captured.elements,
                focus = captured.focus,
                focusPath = collapseRepeats(listOf(focusBefore) + frames.map { it.focused }),
                announcer = captured.announcer,
                announced = newAnnouncements(announcerBefore, frames.map { it.announcer }),
                invariants = countInvariants(rule.recorder.violations().drop(fromViolations)),
                requests = sortRequests(newRequests),
                connections = newConnections,
            )
        label = null
    }

    private fun settle() {
        val compose = rule.compose
        StepLog.timed("parity settle: seq $lastSeq, time $virtualNow, tally") {
            compose.waitUntil(Env.WAIT_MS) { lastSeq == 0L || rule.wire.count("\"seq\":$lastSeq,") > 0 }
            compose.waitUntil(Env.WAIT_MS) { rule.tap.lastTimeAnswerMs == virtualNow }
            val version = runCatching { rule.stack.tallyVersion("poll-1") }.getOrDefault(0L)
            if (version > 0) {
                compose.waitUntil(Env.WAIT_MS) {
                    rule.wire.count("\"version\":$version,") + rule.wire.count("\"version\":$version}") > 0
                }
            }
            compose.waitForIdle()
            val frame = rule.recorder.framesSampled()
            compose.waitUntil(Env.WAIT_MS) { rule.recorder.framesSampled() >= frame + 2 }
        }
    }

    /** What the screen shows now, by shared id, from the unmerged semantics tree. */
    fun capture(): Captured {
        val root =
            rule.compose
                .onAllNodes(isRoot(), useUnmergedTree = true)
                .fetchSemanticsNodes()
                .first()
        val order = mutableListOf<String>()
        val elements = LinkedHashMap<String, TraceElement>()
        var version: String? = null
        var focus: String? = null
        var announcer: String? = null

        fun walk(
            node: SemanticsNode,
            path: String,
        ) {
            val tag = node.config.getOrNull(SemanticsProperties.TestTag)
            val shared = tag != null && isShared(tag)
            if (shared) {
                order += tag
                if (tag !in elements) elements[tag] = element(node, path)
                if (tag == ElementIds.APP_ROOT) version = node.config.getOrNull(OverlayVersionKey)?.toString()
                if (tag == ElementIds.ANNOUNCER) announcer = ownText(node)
            }
            if (node.config.getOrNull(SemanticsProperties.Focused) == true) focus = tag ?: kind(node)
            val childPath = if (shared) tag else "$path>${kind(node)}"
            node.children.forEach { walk(it, childPath) }
        }
        walk(root, "")
        return Captured(version, order, elements, focus, announcer)
    }

    data class Captured(
        val overlayVersion: String?,
        val order: List<String>,
        val elements: Map<String, TraceElement>,
        val focus: String?,
        val announcer: String?,
    )

    private fun element(
        node: SemanticsNode,
        path: String,
    ): TraceElement {
        val bounds = node.boundsInRoot
        val c = node.config
        val attrs = sortedMapOf<String, String>()
        c.getOrNull(SemanticsProperties.Role)?.let { attrs["role"] = it.toString() }
        c.getOrNull(SemanticsProperties.ContentDescription)?.let { attrs["contentDescription"] = it.joinToString(" ") }
        c.getOrNull(SemanticsProperties.StateDescription)?.let { attrs["stateDescription"] = it }
        c.getOrNull(SemanticsProperties.LiveRegion)?.let {
            attrs["liveRegion"] =
                if (it == LiveRegionMode.Polite) "polite" else "assertive"
        }
        if (SemanticsProperties.Heading in c) attrs["heading"] = "true"
        if (SemanticsProperties.Disabled in c) attrs["disabled"] = "true"
        if (SemanticsProperties.HideFromAccessibility in c) attrs["hidden"] = "true"
        c.getOrNull(SemanticsProperties.Selected)?.let { attrs["selected"] = it.toString() }
        c.getOrNull(SemanticsProperties.ToggleableState)?.let { attrs["toggleableState"] = it.toString() }
        if (SemanticsProperties.Focused in c) attrs["focusable"] = "true"
        if (SemanticsActions.OnClick in c) attrs["clickable"] = "true"
        if (SemanticsProperties.VerticalScrollAxisRange in c) attrs["scrollable"] = "vertical"
        return TraceElement(
            tag = kind(node),
            path = path.ifEmpty { "/" },
            visible = node.layoutInfo.isPlaced && bounds.width > 0f && bounds.height > 0f,
            text = text(node),
            attrs = attrs,
        )
    }

    private fun kind(node: SemanticsNode): String =
        node.config
            .getOrNull(SemanticsProperties.Role)
            ?.toString()
            ?.lowercase()
            ?: if (SemanticsProperties.Text in node.config) "text" else "node"

    private fun ownText(node: SemanticsNode): String =
        node.config.getOrNull(SemanticsProperties.Text)?.joinToString("") { it.text } ?: ""

    /** Its own text, then each descendant's: a descendant with a shared id is written {id} (it has its own entry). */
    private fun text(node: SemanticsNode): String {
        val parts = mutableListOf<String>()
        ownText(node).takeIf { it.isNotEmpty() }?.let { parts += it }
        node.children.forEach { child ->
            val tag = child.config.getOrNull(SemanticsProperties.TestTag)
            if (tag != null &&
                isShared(tag)
            ) {
                parts += "{$tag}"
            } else {
                text(child).takeIf { it.isNotEmpty() }?.let { parts += it }
            }
        }
        return parts.joinToString(" ").replace(Regex("\\s+"), " ").trim()
    }

    companion object {
        private val EXACT = ElementIds.all.filter { '<' !in it }.toSet()
        private val FAMILIES = ElementIds.all.filter { '<' in it }.map { it.substringBefore('<') }

        /** A shared id of test-plan/element-ids.md: an exact id or one of the --<key> families. */
        fun isShared(tag: String): Boolean =
            tag in EXACT || FAMILIES.any { tag.startsWith(it) && tag.length > it.length }
    }
}
