package org.matchday.live.e2e.harness

import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** One vote attempt as it went over the network. */
data class VoteAttempt(
    val url: String,
    val idempotencyKey: String?,
    val body: String,
    /** The HTTP status, or null when no answer came (a dropped connection). */
    val status: Int?,
    val replay: Boolean,
)

/**
 * The app's vote requests, seen from inside its OkHttp client (installed with
 * the debug AppGraphs hook):
 * - [recorder] is a network interceptor: it sees every attempt that goes on
 *   the wire, OkHttp's own retries included, with its Idempotency-Key and answer;
 * - [holder] is an application interceptor: while [hold] is on, vote requests
 *   wait inside it, before they reach vote-service, until [release]. This is
 *   the Android form of the scenarios' hold_vote_requests (VOTE-004).
 * Only POST /polls/<id>/votes is touched; every other request passes straight through.
 */
class VoteTraffic {
    private val lock = Any()
    private val seen = mutableListOf<VoteAttempt>()
    private var gate: CountDownLatch? = null
    private var waiting = 0

    fun attempts(): List<VoteAttempt> = synchronized(lock) { seen.toList() }

    /** Vote requests held right now. */
    fun held(): Int = synchronized(lock) { waiting }

    fun hold() = synchronized(lock) { if (gate == null) gate = CountDownLatch(1) }

    fun release() {
        val open = synchronized(lock) { gate.also { gate = null } }
        open?.countDown()
    }

    private fun isVote(chain: Interceptor.Chain) =
        chain.request().method == "POST" &&
            chain
                .request()
                .url.encodedPath
                .endsWith("/votes")

    val holder =
        Interceptor { chain ->
            val latch = if (isVote(chain)) synchronized(lock) { gate?.also { waiting += 1 } } else null
            if (latch != null) {
                try {
                    // Bounds a hang only: the test releases the request after the poll closes.
                    check(
                        latch.await(2 * Env.WAIT_MS, TimeUnit.MILLISECONDS),
                    ) { "a held vote request was never released" }
                } finally {
                    synchronized(lock) { waiting -= 1 }
                }
            }
            chain.proceed(chain.request())
        }

    val recorder =
        Interceptor { chain ->
            if (!isVote(chain)) return@Interceptor chain.proceed(chain.request())
            val request = chain.request()
            val body = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
            val key = request.header("Idempotency-Key")
            val response: Response =
                try {
                    chain.proceed(request)
                } catch (e: IOException) {
                    synchronized(lock) { seen += VoteAttempt(request.url.toString(), key, body, null, false) }
                    throw e
                }
            synchronized(lock) {
                seen +=
                    VoteAttempt(
                        request.url.toString(),
                        key,
                        body,
                        response.code,
                        response.header("Idempotent-Replay") == "true",
                    )
            }
            response
        }
}
