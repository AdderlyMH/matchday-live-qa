package org.matchday.live.net

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.matchday.live.core.ClientSocket
import org.matchday.live.core.HttpResponse
import org.matchday.live.core.HttpTransport
import org.matchday.live.core.LiveTransport
import org.matchday.live.core.SocketListener
import java.util.concurrent.atomic.AtomicBoolean

/** WebSocket close code for a socket that dropped without a close frame. */
private const val CLOSE_ABNORMAL = 1006
private const val CLOSE_NORMAL = 1000

/**
 * WebSockets over OkHttp. OkHttp calls back on its reader thread; every
 * callback is re-posted to [scope] (the main thread), in arrival order, as the
 * LiveTransport contract asks. Binary frames are ignored.
 */
class OkHttpLiveTransport(
    private val client: OkHttpClient,
    private val scope: CoroutineScope,
    /** Sees every text frame on OkHttp's thread, before it is posted (AppGraph.liveMessageTap). */
    private val tap: (url: String, text: String) -> Unit = { _, _ -> },
) : LiveTransport {
    override fun open(
        url: String,
        listener: SocketListener,
    ): ClientSocket {
        val closed = AtomicBoolean(false)
        val deliverClose = { code: Int ->
            if (closed.compareAndSet(false, true)) scope.launch { listener.onClosed(code) }
        }
        val socket =
            client.newWebSocket(
                Request.Builder().url(url).build(),
                object : WebSocketListener() {
                    override fun onMessage(
                        webSocket: WebSocket,
                        text: String,
                    ) {
                        if (closed.get()) return
                        tap(url, text)
                        scope.launch { listener.onMessage(text) }
                    }

                    override fun onClosing(
                        webSocket: WebSocket,
                        code: Int,
                        reason: String,
                    ) {
                        webSocket.close(CLOSE_NORMAL, null)
                        deliverClose(code)
                    }

                    override fun onClosed(
                        webSocket: WebSocket,
                        code: Int,
                        reason: String,
                    ) {
                        deliverClose(code)
                    }

                    override fun onFailure(
                        webSocket: WebSocket,
                        t: Throwable,
                        response: Response?,
                    ) {
                        deliverClose(CLOSE_ABNORMAL)
                    }
                },
            )
        return object : ClientSocket {
            override fun close() {
                if (!socket.close(CLOSE_NORMAL, null)) socket.cancel()
                deliverClose(CLOSE_NORMAL)
            }
        }
    }
}

/** HTTP over OkHttp, off the main thread. A network error throws IOException, as HttpTransport says. */
class OkHttpHttpTransport(
    private val client: OkHttpClient,
) : HttpTransport {
    override suspend fun request(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: String?,
    ): HttpResponse =
        withContext(Dispatchers.IO) {
            val contentType = headers.entries.firstOrNull { it.key.equals("content-type", ignoreCase = true) }?.value
            val requestBody = body?.toRequestBody((contentType ?: "application/json").toMediaType())
            val request =
                Request
                    .Builder()
                    .url(url)
                    .method(method, requestBody)
                    .apply { headers.forEach { (name, value) -> header(name, value) } }
                    .build()
            client.newCall(request).execute().use { response ->
                HttpResponse(response.code, response.body.string())
            }
        }
}
