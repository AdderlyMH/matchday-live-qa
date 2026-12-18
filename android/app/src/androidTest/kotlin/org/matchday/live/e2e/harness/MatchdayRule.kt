package org.matchday.live.e2e.harness

import android.content.Intent
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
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

    /** After every test: closes and restores everything. */
    private fun finish() {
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
     */
    fun start(
        scenario: String,
        member: String = "member-a",
        arrival: Arrival = Arrival.AS_EMITTED,
        startAtMs: Long = 0,
    ): Session {
        StepLog.reset("session $scenario member=$member arrival=${arrival.wire} startAt=$startAtMs")
        net.up()
        val run = stack.load(scenario)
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
                        .addInterceptor(HandshakeLog.interceptor)
                        .addInterceptor(votes.holder)
                        .addNetworkInterceptor(votes.recorder)
                },
                liveMessageTap = wire::record,
            )
        SystemDialogs.closeErrorDialogs()
        recorder.start()
        started = true
        val intent =
            Intent(InstrumentationRegistry.getInstrumentation().targetContext, MainActivity::class.java)
                .putExtra(AppConfig.EXTRA_LIVE_URL, Env.APP_LIVE_URL)
                .putExtra(AppConfig.EXTRA_VOTE_URL, Env.APP_VOTE_URL)
                .putExtra(AppConfig.EXTRA_MEMBER, member)
        val launched = ActivityScenario.launch<MainActivity>(intent)
        val s = Session(this, launched, run, arrival, timeline, member)
        session = s
        StepLog.timed("app ready (app-root, no banner, a match period)") {
            compose.waitUntil(Env.WAIT_MS) {
                exists("app-root") && !exists("connection-banner") && text("match-period") in PERIODS
            }
        }
        recorder.ready = true
        return s
    }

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
    ) {
        val now: Long get() = timeline.now

        /**
         * Advances live-sim to the step time [atMs] (absolute, t+N ms) with the
         * session's arrival order, then waits until vote-service has applied
         * what was emitted (wait-for-seq with min_run). Returns the emitted events.
         */
        fun advanceTo(atMs: Long): List<Emitted> {
            val emitted = rule.stack.advance(timeline.deltaTo(atMs), arrival)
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
