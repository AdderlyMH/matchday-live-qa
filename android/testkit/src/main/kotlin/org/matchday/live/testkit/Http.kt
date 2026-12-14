package org.matchday.live.testkit

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI

/** One HTTP call made by the harness, kept for the failure artifacts. */
data class ControlCall(
    val method: String,
    val url: String,
    val body: String?,
    var status: Int? = null,
    var response: String = "",
) {
    fun render(): String = "$method $url${body?.let { " $it" } ?: ""} -> ${status ?: "-"} $response"
}

/**
 * Plain HttpURLConnection (works on the JVM and on Android), JSON bodies,
 * bounded connect and read timeouts (they bound a hang; waits are server side).
 * Every call goes into [log]; an answer that is not 2xx throws.
 */
internal class Http(
    private val log: (ControlCall) -> Unit,
) {
    fun call(
        method: String,
        url: String,
        body: String? = null,
    ): String {
        val entry = ControlCall(method, url, body)
        log(entry)
        val connection = URI(url).toURL().openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("content-type", "application/json")
                connection.outputStream.use { it.write(body.toByteArray()) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.use { it.readBytes().decodeToString() } ?: ""
            entry.status = status
            entry.response = if (text.length > 2000) text.take(2000) + "…" else text
            check(status in 200..299) { "$method $url: HTTP $status $text" }
            return text
        } catch (e: IOException) {
            entry.response = "network error: ${e.message}"
            throw e
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        /** Bounds a hang: wait-for-seq waits at most 10 s on the server. */
        const val TIMEOUT_MS = 20_000
    }
}
