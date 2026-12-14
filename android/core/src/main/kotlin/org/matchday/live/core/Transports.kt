package org.matchday.live.core

import java.io.IOException

/**
 * The I/O the clients need, as small interfaces: the app implements them with
 * OkHttp, tests with fakes they drive by hand.
 *
 * Threading contract: an implementation delivers every callback on the
 * [Scheduler]'s thread, in the order the frames arrived.
 */
interface LiveTransport {
    /** Opens a WebSocket to [url]. Text frames go to [listener]; binary frames are ignored. */
    fun open(
        url: String,
        listener: SocketListener,
    ): ClientSocket
}

interface SocketListener {
    fun onMessage(text: String)

    /** Called once, when the socket is gone for any reason. 1006 when it dropped without a close frame. */
    fun onClosed(code: Int)
}

interface ClientSocket {
    /** Closes the socket. The client has already forgotten it, so its onClosed is ignored. */
    fun close()
}

/** Down until the first message of a connection arrives. */
enum class ConnectionStatus { CONNECTING, CONNECTED, RECONNECTING }

data class HttpResponse(
    val status: Int,
    val body: String?,
)

interface HttpTransport {
    /**
     * Sends one request and returns the answer, whatever its status.
     * Throws [IOException] when there is no answer (network error, connection reset).
     */
    suspend fun request(
        method: String,
        url: String,
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
    ): HttpResponse
}

/** `http://host:4000` plus `/live` gives `ws://host:4000/live` (https gives wss). */
fun toWebSocketUrl(
    base: String,
    path: String,
): String {
    val url = base.trimEnd('/') + path
    return when {
        url.startsWith("https://") -> "wss://" + url.removePrefix("https://")
        url.startsWith("http://") -> "ws://" + url.removePrefix("http://")
        else -> url
    }
}
