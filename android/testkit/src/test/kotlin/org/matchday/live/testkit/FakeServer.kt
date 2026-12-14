package org.matchday.live.testkit

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress

/** One recorded request to the fake server. */
data class Seen(
    val method: String,
    val path: String,
    val body: String,
)

/**
 * A tiny HTTP server on a free port that answers from a routing function and
 * records every request, so the clients are tested over real HTTP.
 */
class FakeServer(
    private val route: (Seen) -> Pair<Int, String>,
) : AutoCloseable {
    val seen = mutableListOf<Seen>()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

    init {
        server.createContext("/") { exchange ->
            val request =
                Seen(
                    exchange.requestMethod,
                    exchange.requestURI.toString(),
                    exchange.requestBody.readBytes().decodeToString(),
                )
            synchronized(seen) { seen += request }
            val (status, body) = route(request)
            val bytes = body.toByteArray()
            exchange.responseHeaders.add("content-type", "application/json")
            exchange.sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
            if (bytes.isNotEmpty()) exchange.responseBody.use { it.write(bytes) }
            exchange.close()
        }
        server.start()
    }

    val url: String get() = "http://127.0.0.1:${server.address.port}"

    override fun close() = server.stop(0)
}
