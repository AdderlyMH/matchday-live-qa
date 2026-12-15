package org.matchday.live

import android.os.SystemClock
import android.view.Choreographer
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.OkHttpClient
import org.matchday.live.core.CoroutineScheduler
import org.matchday.live.core.FrameClock
import org.matchday.live.core.MonotonicClock
import org.matchday.live.core.Scheduler
import kotlin.coroutines.resume

/**
 * Manual dependency injection (no Hilt): everything MatchViewModel needs from
 * the platform. The release build always uses the defaults. In the debug build
 * an instrumented test (phase 3B) replaces it through [AppGraphs.override]
 * before the activity starts, for example with an OkHttp interceptor that
 * holds vote requests (VOTE-004), other base URLs, or another Scheduler.
 */
class AppGraph(
    /** Builds the one OkHttpClient used for HTTP and both WebSockets. */
    val httpClientBuilder: () -> OkHttpClient.Builder = { OkHttpClient.Builder() },
    /** Overrides the live-sim base URL from defaults and intent extras. */
    val liveUrl: String? = null,
    /** Overrides the vote-service base URL from defaults and intent extras. */
    val voteUrl: String? = null,
    /** The dispatcher every client, reducer and the store run on: one thread. */
    val dispatcher: CoroutineDispatcher = Dispatchers.Main,
    /** Timers, frames and async work for the store, in the view model's scope. */
    val schedulerFactory: (
        CoroutineScope,
    ) -> Scheduler = { scope -> CoroutineScheduler(scope, ChoreographerFrameClock) },
    /** Never the wall clock (R-05). */
    val monotonic: MonotonicClock = MonotonicClock { SystemClock.elapsedRealtime() },
    /**
     * Sees every WebSocket text frame the app receives (live-sim and
     * vote-service), on OkHttp's thread, before the app handles it. Tests use it
     * to know a message (an injected duplicate, a flag change) has arrived
     * before they check that the screen did or did not change. Default: nothing.
     */
    val liveMessageTap: (url: String, text: String) -> Unit = { _, _ -> },
)

/** Waits for the next display frame, so one burst of live messages is drawn once (R-01). */
object ChoreographerFrameClock : FrameClock {
    override suspend fun awaitFrame() =
        suspendCancellableCoroutine { continuation ->
            val choreographer = Choreographer.getInstance()
            val callback = Choreographer.FrameCallback { continuation.resume(Unit) }
            choreographer.postFrameCallback(callback)
            continuation.invokeOnCancellation { choreographer.removeFrameCallback(callback) }
        }
}
