package org.matchday.live.e2e.harness

import android.os.SystemClock
import okhttp3.Interceptor
import java.io.IOException

/**
 * Logs every WebSocket handshake the app makes (live-sim and vote-service
 * /live): when it started and how it ended (101, or an error after how long).
 * Installed as an APPLICATION interceptor: OkHttp skips network interceptors
 * for WebSocket calls. The reconnect attempts after a network cut show in the
 * step log (tag MatchdayE2E).
 */
object HandshakeLog {
    val interceptor =
        Interceptor { chain ->
            val request = chain.request()
            if (request.header("Upgrade") != "websocket") return@Interceptor chain.proceed(request)
            val target = request.url.run { "$host:$port$encodedPath${encodedQuery?.let { "?$it" } ?: ""}" }
            val from = SystemClock.elapsedRealtime()
            StepLog.i("handshake start $target")
            try {
                chain.proceed(request).also {
                    StepLog.i("handshake $target -> ${it.code} (${SystemClock.elapsedRealtime() - from} ms)")
                }
            } catch (e: IOException) {
                StepLog.i("handshake $target failed after ${SystemClock.elapsedRealtime() - from} ms: $e")
                throw e
            }
        }
}
