package org.matchday.live.e2e.harness

import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.test.platform.app.InstrumentationRegistry

/**
 * Every WebSocket text frame the app received, seen through the debug
 * AppGraph.liveMessageTap (the Android form of tv-web's CDP frame watch). A
 * test waits until a message arrived, then until the main thread is idle, so
 * the app has handled it, before it checks that the screen did not change.
 */
class WireTap {
    private val lock = Any()
    private val frames = mutableListOf<Pair<String, String>>()

    fun record(
        url: String,
        text: String,
    ) {
        synchronized(lock) { frames += url to text }
        // Connection-level messages go to the step log: they show when each socket (re)connected.
        CONNECTION_MESSAGE.find(text.take(40))?.let {
            StepLog.i("received ${it.groupValues[1]} on ${url.substringBefore('?').substringAfter("://")}")
        }
    }

    private companion object {
        val CONNECTION_MESSAGE = Regex(""""type":"(snapshot|resumed|tally_snapshot)"""")
    }

    /** How many frames received so far contain [fragment]. */
    fun count(fragment: String): Int = synchronized(lock) { frames.count { it.second.contains(fragment) } }

    /**
     * Waits until at least [times] frames containing [fragment] arrived, then
     * until the main thread has handled everything posted (the app's onMessage).
     */
    fun waitFor(
        compose: ComposeTestRule,
        fragment: String,
        times: Int = 1,
    ) {
        try {
            compose.waitUntil(Env.WAIT_MS) { count(fragment) >= times }
        } catch (e: Throwable) {
            throw AssertionError("the app never received $times frame(s) with $fragment (got ${count(fragment)})", e)
        }
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        compose.waitForIdle()
    }
}
