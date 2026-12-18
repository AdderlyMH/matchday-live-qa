package org.matchday.live.e2e.harness

import android.app.Activity
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import org.matchday.live.testkit.FrameInvariants
import org.matchday.live.testkit.FrameNode

/** What one frame showed, logged when it differs from the frame before. */
data class FrameState(
    val frame: Long,
    val tags: Set<String>,
    val focused: String?,
    val announcer: String,
    val voteStatus: String?,
    /** The overlay app-root says drew this frame (1 or 2, phase 7B), null before app-root exists. */
    val overlay: Int? = null,
) {
    fun has(tag: String) = tag in tags
}

/**
 * The Android form of tv-web's recorder (docs/adr/0006, 0008). A Choreographer
 * frame callback on the main thread reads the Compose semantics tree of the
 * resumed activity on EVERY frame and checks the invariants of
 * [FrameInvariants] (I1 both overlays, I2 focus lost after ready, I3 duplicate
 * feed item); uncaught exceptions on the main thread are recorded too (I4).
 * Every test ends with [assertClean]. The state log lets tests check transient
 * states ("the first frame without the ad overlay already has the poll").
 */
class FrameRecorder {
    private val lock = Any()
    private val violations = mutableListOf<String>()
    private val states = mutableListOf<FrameState>()
    private var frames = 0L
    private var running = false

    /** Set once the app is ready (app-root, no banner, a snapshot on screen): I2 applies from then on. */
    @Volatile
    var ready = false

    private var previousHandler: Thread.UncaughtExceptionHandler? = null

    private val callback =
        object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                if (!running) return
                sample()
                Choreographer.getInstance().postFrameCallback(this)
            }
        }

    fun start() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            running = true
            Choreographer.getInstance().postFrameCallback(callback)
            val main = Thread.currentThread()
            previousHandler = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler { thread, error ->
                if (thread ==
                    main
                ) {
                    synchronized(lock) { violations += "I4 uncaught exception on the main thread: $error" }
                }
                previousHandler?.uncaughtException(thread, error)
            }
        }
    }

    fun stop() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            running = false
            Choreographer.getInstance().removeFrameCallback(callback)
            Thread.setDefaultUncaughtExceptionHandler(previousHandler)
        }
    }

    fun violations(): List<String> = synchronized(lock) { violations.toList() }

    fun states(): List<FrameState> = synchronized(lock) { states.toList() }

    fun framesSampled(): Long = synchronized(lock) { frames }

    fun assertClean() {
        val found = violations()
        check(found.isEmpty()) { "frame invariants violated (${found.size}):\n" + found.take(20).joinToString("\n") }
    }

    private fun sample() {
        val nodes = currentNodes() ?: return
        val frame = synchronized(lock) { ++frames }
        val frameNodes =
            nodes.map { node ->
                val focused = node.config.getOrNull(SemanticsProperties.Focused)
                FrameNode(
                    node.config.getOrNull(SemanticsProperties.TestTag),
                    focusable = focused != null,
                    focused =
                        focused == true,
                )
            }
        val found = FrameInvariants.check(frameNodes, ready)
        val textOf = { tag: String ->
            nodes
                .firstOrNull { it.config.getOrNull(SemanticsProperties.TestTag) == tag }
                ?.config
                ?.getOrNull(SemanticsProperties.Text)
                ?.joinToString("") { it.text }
        }
        val state =
            FrameState(
                frame = frame,
                tags = frameNodes.mapNotNull { it.tag }.toSet(),
                focused = frameNodes.firstOrNull { it.focused }?.tag,
                announcer = textOf("announcer") ?: "",
                voteStatus = textOf("poll-vote-status"),
                overlay =
                    nodes
                        .firstOrNull { it.config.getOrNull(SemanticsProperties.TestTag) == "app-root" }
                        ?.config
                        ?.getOrNull(org.matchday.live.ui.OverlayVersionKey),
            )
        synchronized(lock) {
            found.forEach { violations += "frame $frame: $it" }
            val last = states.lastOrNull()
            if (last == null || last.copy(frame = 0) != state.copy(frame = 0)) states += state
            if (states.size > MAX_STATES) states.removeAt(0)
        }
    }

    /** The unmerged semantics nodes of the resumed activity's Compose root, or null if there is none yet. */
    private fun currentNodes(): List<SemanticsNode>? {
        val activity: Activity =
            ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).firstOrNull()
                ?: return null
        val root = findComposeRoot(activity.window.decorView) ?: return null
        val all = mutableListOf<SemanticsNode>()

        fun walk(node: SemanticsNode) {
            all += node
            node.children.forEach { walk(it) }
        }
        walk(root.semanticsOwner.unmergedRootSemanticsNode)
        return all
    }

    private fun findComposeRoot(view: View): ViewRootForTest? {
        if (view is ViewRootForTest) return view
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) findComposeRoot(view.getChildAt(i))?.let { return it }
        }
        return null
    }

    companion object {
        const val MAX_STATES = 2000
    }
}
