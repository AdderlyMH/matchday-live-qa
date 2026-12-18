package org.matchday.live.e2e.harness

import android.content.Intent
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import okhttp3.OkHttpClient
import org.junit.rules.RuleChain
import org.junit.rules.TestRule
import org.junit.runner.Description
import org.junit.runners.model.Statement
import org.matchday.live.AppConfig
import org.matchday.live.AppGraph
import org.matchday.live.AppGraphs
import org.matchday.live.MainActivity
import org.matchday.live.testkit.Arrival
import org.matchday.live.testkit.Emitted
import org.matchday.live.testkit.NetSwitchClient
import org.matchday.live.testkit.StackClient
import org.matchday.live.testkit.VirtualTimeline

/**
 * Everything one instrumented scenario test needs, as one JUnit rule:
 * ACCESS_LOCAL_NETWORK granted (Android 17 blocks 10.0.2.2 without it), a
 * Compose test rule for the activity the session launches, the frame recorder,
 * failure artifacts, and [start] to open a session. After the test it closes
 * the activity, restores the network, releases held votes, removes the AppGraph
 * override and asserts the frame invariants (docs/adr/0008).
 */
class MatchdayRule : TestRule {
    val compose: ComposeTestRule = createEmptyComposeRule()
    val stack = StackClient(Env.LIVE_SIM_URL, Env.VOTE_URL)
    val net =
        NetSwitchClient(Env.NET_SWITCH_URL) { call ->
            synchronized(netCalls) { netCalls += call.render() }
            StepLog.i("net-switch ${call.method} ${call.url.substringAfterLast('/')}")
        }
    val votes = VoteTraffic()
    val wire = WireTap()
    val recorder = FrameRecorder()

    /** Every request the app sends (phase 7B parity traces); passive. */
    val tap = RequestTap()
    private var tracer: ParityTracer? = null
    private var testName = ""
    private val netCalls = mutableListOf<String>()
    private var session: Session? = null
    private var started = false

    private val artifacts =
        FailureArtifacts {
            FailureArtifacts.ArtifactSources(
                controlCalls = stack.calls().map { it.render() } + synchronized(netCalls) { netCalls.toList() },
                frames = recorder.violations().map { "VIOLATION $it" } + recorder.states().map { it.toString() },
                votes = votes.attempts().map { it.toString() },
            )
        }

    override fun apply(
        base: Statement,
        description: Description,
    ): Statement {
        testName = description.methodName ?: description.displayName
        val cleanup =
            object : TestRule {
                override fun apply(
                    inner: Statement,
                    d: Description,
                ): Statement =
                    object : Statement() {
                        override fun evaluate() {
                            var failure: Throwable? = null
                            try {
                                inner.evaluate()
                            } catch (t: Throwable) {
                                failure = t
                            }
                            // While the app is still on screen: the parity trace (best effort: a missing
                            // trace fails npm run parity, not this test), the invariants, the artifacts.
                            writeTrace(failed = failure != null)
                            // While the app is still on screen: the invariants, then the artifacts.
                            if (failure == null) failure = runCatching { assertInvariants() }.exceptionOrNull()
                            failure?.let { artifacts.capture(it, d) }
                            try {
                                finish()
                            } catch (t: Throwable) {
                                if (failure == null) failure = t else failure.addSuppressed(t)
                            }
                            failure?.let { throw it }
                        }
                    }
            }
        return RuleChain
            .outerRule(GrantPermissionRule.grant(LOCAL_NETWORK))
            .around(compose)
            .around(cleanup)
            .apply(base, description)
    }

    /** At the end of every test, before the app closes: the frame invariants held, and frames were sampled. */
    private fun assertInvariants() {
        recorder.stop()
        recorder.assertClean()
        if (started) {
            check(recorder.framesSampled() > 0) {
                "the frame recorder sampled no frame: the invariants were not checked"
            }
        }
    }

    private fun writeTrace(failed: Boolean) {
        val t = tracer ?: return
        runCatching { t.write(t.finish(failed)) }.onFailure { StepLog.i("parity trace not written: $it") }
    }

    /** After every test: closes and restores everything. */
    private fun finish() {
        tracer = null
        tap.reset()
        votes.release()
        try {
            net.up()
        } catch (_: java.io.IOException) {
            // net-switch is not running: nothing to restore.
        }
        session?.scenario?.close()
        session = null
        AppGraphs.override = null
        recorder.stop()
    }

    /**
     * Opens a session: loads [scenario] in live-sim (a new run), waits until
     * vote-service follows that run, optionally advances to [startAtMs] before
     * the app opens (a member who joins late), then launches MainActivity
     * through the net-switch proxies for [member] and waits until the app is
     * ready: app-root present, connection-banner gone, a real match period shown.
     *
     * [overlay] V2 sets overlay.v2 on at load (a parity run, test-plan/FORMAT.md):
     * no flag_change, so every seq is the same as in the V1 run. With [traced],
     * the run writes a parity trace (test-plan/parity/README.md).
     */
    fun start(
        scenario: String,
        member: String = "member-a",
        arrival: Arrival = Arrival.AS_EMITTED,
        startAtMs: Long = 0,
        overlay: Overlay = Overlay.V1,
        traced: Traced? = null,
    ): Session {
        StepLog.reset(
            "session $scenario member=$member arrival=${arrival.wire} startAt=$startAtMs overlay=${overlay.wire}",
        )
        net.up()
        val run = stack.load(scenario, overlay.flags)
        stack.waitForSeq(0, run)
        StepLog.i("loaded $scenario: run $run, vote-service follows it")
        val timeline = VirtualTimeline()
        if (startAtMs > 0) {
            val emitted = stack.advance(timeline.deltaTo(startAtMs))
            emitted.lastOrNull()?.let { stack.waitForSeq(it.seq, run) }
        }
        AppGraphs.override =
            AppGraph(
                httpClientBuilder = {
                    OkHttpClient
                        .Builder()
                        .addInterceptor(tap.interceptor)
                        .addInterceptor(HandshakeLog.interceptor)
                        .addInterceptor(votes.holder)
                        .addNetworkInterceptor(votes.recorder)
                },
                liveMessageTap = wire::record,
            )
        SystemDialogs.closeErrorDialogs()
        recorder.start()
        started = true
        tracer =
            traced?.let { t ->
                ParityTracer(this, t, overlay, testName, run).also { pt ->
                    pt.virtualNow = startAtMs
                    tap.listener = pt::onRequest
                    pt.step("launch")
                }
            }
        val intent =
            Intent(InstrumentationRegistry.getInstrumentation().targetContext, MainActivity::class.java)
                .putExtra(AppConfig.EXTRA_LIVE_URL, Env.APP_LIVE_URL)
                .putExtra(AppConfig.EXTRA_VOTE_URL, Env.APP_VOTE_URL)
                .putExtra(AppConfig.EXTRA_MEMBER, member)
        val launched = ActivityScenario.launch<MainActivity>(intent)
        val s = Session(this, launched, run, arrival, timeline, member, tracer)
        session = s
        StepLog.timed("app ready (app-root, no banner, a match period)") {
            compose.waitUntil(Env.WAIT_MS) {
                exists("app-root") && !exists("connection-banner") && text("match-period") in PERIODS
            }
        }
        recorder.ready = true
        val expected = if (overlay == Overlay.V2) 2 else 1
        StepLog.timed("overlay v$expected drawn") { compose.waitUntil(Env.WAIT_MS) { overlayVersion() == expected } }
        return s
    }

    /** The overlay version app-root carries (1 or 2), null before the screen exists. */
    fun overlayVersion(): Int? =
        compose
            .onAllNodes(
                androidx.compose.ui.test
                    .hasTestTag("app-root"),
                useUnmergedTree = true,
            ).fetchSemanticsNodes()
            .firstOrNull()
            ?.config
            ?.getOrNull(org.matchday.live.ui.OverlayVersionKey)

    // ------------------------------------------------------------ UI queries (unmerged tree, by shared id)

    fun exists(tag: String): Boolean = count(tag) > 0

    fun count(tag: String): Int =
        compose
            .onAllNodes(
                androidx.compose.ui.test
                    .hasTestTag(tag),
                useUnmergedTree = true,
            ).fetchSemanticsNodes()
            .size

    fun text(tag: String): String? = Ui.text(compose, tag)

    class Session(
        val rule: MatchdayRule,
        val scenario: ActivityScenario<MainActivity>,
        val run: Long,
        private val arrival: Arrival,
        private val timeline: VirtualTimeline,
        val member: String,
        /** The parity trace of this run, when it writes one. */
        val tracer: ParityTracer? = null,
    ) {
        val now: Long get() = timeline.now

        /** A member action, as one trace step: the step before it is closed (settled) first. */
        fun act(
            label: String,
            action: () -> Unit,
        ) {
            tracer?.step(label)
            action()
        }

        /** Taps the element with [tag] (a mobile OK). */
        fun tap(tag: String) = act("tap $tag") { Ui.node(rule.compose, tag).performClick() }

        /** Changes a flag through live-sim (a flag_change at the current virtual time). */
        fun setFlag(
            name: String,
            enabled: Boolean,
        ) = act("flag $name=$enabled") {
            val seq = rule.stack.setFlag(name, enabled)
            tracer?.lastSeq = seq
        }

        /**
         * Advances live-sim to the step time [atMs] (absolute, t+N ms) with the
         * session's arrival order, then waits until vote-service has applied
         * what was emitted (wait-for-seq with min_run). Returns the emitted events.
         */
        fun advanceTo(atMs: Long): List<Emitted> {
            tracer?.step("advance t+${atMs}ms")
            val emitted = rule.stack.advance(timeline.deltaTo(atMs), arrival)
            tracer?.let { t ->
                t.virtualNow = atMs
                emitted.lastOrNull()?.let { t.lastSeq = it.seq }
                t.describe("advance t+${atMs}ms: ${emitted.joinToString(", ") { it.type }.ifEmpty { "nothing" }}")
            }
            emitted.lastOrNull()?.let { rule.stack.waitForSeq(it.seq, run) }
            StepLog.i(
                "advanced to t+${atMs}ms: ${emitted.joinToString {
                    "${it.seq} ${it.type}"
                }.ifEmpty { "nothing emitted" }}",
            )
            return emitted
        }

        fun isResumed(): Boolean = scenario.state == Lifecycle.State.RESUMED
    }

    companion object {
        const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
        val PERIODS = setOf("Pre-match", "First half", "Half time", "Second half", "Full time")
    }
}
