package org.matchday.live.core.support

import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import org.matchday.live.core.Cancel
import org.matchday.live.core.ClientSocket
import org.matchday.live.core.CoroutineScheduler
import org.matchday.live.core.FrameClock
import org.matchday.live.core.HttpResponse
import org.matchday.live.core.HttpTransport
import org.matchday.live.core.LiveTransport
import org.matchday.live.core.Scheduler
import org.matchday.live.core.SocketListener
import java.io.IOException
import kotlin.coroutines.resume

/**
 * Frames that come only when the test paints one. Nothing waits on real time
 * (CLAUDE.md rule 4): a frame is a gate the test opens.
 */
class ManualFrames : FrameClock {
    private val waiting = mutableListOf<CancellableContinuation<Unit>>()

    override suspend fun awaitFrame() =
        suspendCancellableCoroutine { c ->
            waiting += c
            c.invokeOnCancellation { waiting.remove(c) }
        }

    val pending: Int get() = waiting.size

    fun release(): Int {
        val due = waiting.toList()
        waiting.clear()
        due.forEach { it.resume(Unit) }
        return due.size
    }
}

/** Wraps a scheduler and records every timer, so tests can check backoff delays and pending timers. */
class RecordingScheduler(
    private val inner: Scheduler,
) : Scheduler {
    private class Entry(
        val delayMs: Long,
    )

    private val live = mutableListOf<Entry>()

    /** Every timer delay ever requested, in order. */
    val history = mutableListOf<Long>()

    /** Delays of the timers still waiting to run, oldest first. */
    val delays: List<Long> get() = live.map { it.delayMs }
    val pending: Int get() = live.size

    override fun schedule(
        delayMs: Long,
        task: () -> Unit,
    ): Cancel {
        history += delayMs
        val entry = Entry(delayMs)
        live += entry
        val cancel =
            inner.schedule(delayMs) {
                live.remove(entry)
                task()
            }
        return Cancel {
            live.remove(entry)
            cancel.cancel()
        }
    }

    override fun frame(task: () -> Unit): Cancel = inner.frame(task)

    override fun launch(block: suspend () -> Unit): Cancel = inner.launch(block)
}

/**
 * Virtual time for one test: the real [CoroutineScheduler] on runTest's
 * dispatcher, frames the test paints by hand, and helpers to move time.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class VirtualTime(
    val scope: TestScope,
) {
    val frames = ManualFrames()
    val scheduler = RecordingScheduler(CoroutineScheduler(scope.backgroundScope, frames))

    /** Runs everything due now (no time passes). */
    fun run() = scope.runCurrent()

    /** Moves virtual time forward by [ms] and runs everything due up to and at the new time. */
    fun advance(ms: Long) {
        scope.advanceTimeBy(ms)
        scope.runCurrent()
    }

    /** Frames requested and not painted yet. */
    val pendingFrames: Int
        get() {
            run()
            return frames.pending
        }

    /** Paints one frame: every frame task requested so far runs. Returns how many ran. */
    fun paint(): Int {
        run()
        val painted = frames.release()
        run()
        return painted
    }
}

/** A socket the test drives by hand: push messages, drop it. */
class FakeSocket(
    val url: String,
    private val listener: SocketListener,
) : ClientSocket {
    var closedByClient = false
        private set
    var isClosed = false
        private set

    override fun close() {
        closedByClient = true
        drop(1000)
    }

    /** The query string the client connected with. */
    val query: Map<String, String>
        get() =
            url.substringAfter('?', "").split('&').filter { it.isNotEmpty() }.associate {
                it.substringBefore('=') to it.substringAfter('=')
            }

    fun send(text: String) {
        check(!isClosed) { "FakeSocket $url: send after close" }
        listener.onMessage(text)
    }

    fun drop(code: Int = 1006) {
        if (isClosed) return
        isClosed = true
        listener.onClosed(code)
    }
}

class FakeTransport : LiveTransport {
    val sockets = mutableListOf<FakeSocket>()

    override fun open(
        url: String,
        listener: SocketListener,
    ): ClientSocket = FakeSocket(url, listener).also { sockets += it }

    fun last(): FakeSocket = sockets.lastOrNull() ?: error("no socket made yet")
}

data class RecordedRequest(
    val method: String,
    val url: String,
    val headers: Map<String, String>,
    val body: String?,
)

class PendingVote(
    val request: RecordedRequest,
    private val answer: CompletableDeferred<HttpResponse>,
) {
    fun respond(
        status: Int,
        body: String?,
    ) {
        answer.complete(HttpResponse(status, body))
    }

    fun failNetwork() {
        answer.completeExceptionally(IOException("connection reset"))
    }
}

/**
 * A fake of live-sim and vote-service over HTTP: GET /polls and GET /time
 * answer from fields the test sets; POST /polls/:id/votes waits until the test
 * answers it. Every request is recorded.
 */
class FakeHttp(
    var pollsBody: String = pollsJson(POLL_1),
    var pollsStatus: Int = 200,
    var timeBody: String = """{"virtual_ms":0,"running":false,"mode":"manual"}""",
) : HttpTransport {
    val requests = mutableListOf<RecordedRequest>()
    val votes = mutableListOf<PendingVote>()

    override suspend fun request(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: String?,
    ): HttpResponse {
        val request = RecordedRequest(method, url, headers, body)
        requests += request
        val path = url.substringAfter("://").substringAfter('/', "").let { "/$it" }
        return when {
            method == "GET" && path == "/polls" -> {
                HttpResponse(pollsStatus, pollsBody)
            }

            method == "GET" && path == "/time" -> {
                HttpResponse(200, timeBody)
            }

            method == "POST" && Regex("^/polls/[^/]+/votes$").matches(path) -> {
                val answer = CompletableDeferred<HttpResponse>()
                votes += PendingVote(request, answer)
                answer.await()
            }

            else -> {
                HttpResponse(404, """{"error":"not found"}""")
            }
        }
    }

    fun votePosts(): List<RecordedRequest> = requests.filter { it.method == "POST" }

    fun lastVote(): PendingVote = votes.lastOrNull() ?: error("no vote sent")
}
