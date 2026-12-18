package org.matchday.live.core.support

import kotlinx.coroutines.future.await
import org.matchday.live.core.HttpResponse
import org.matchday.live.core.HttpTransport
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse.BodyHandlers

/**
 * A real HTTP transport for the consumer pact tests (the app uses OkHttp,
 * which :core does not depend on): the JDK's HttpClient, HTTP/1.1, so
 * MatchApi's requests reach Pact's mock server exactly as it builds them.
 */
class JdkHttp : HttpTransport {
    private val client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build()

    override suspend fun request(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: String?,
    ): HttpResponse {
        val publisher = body?.let { HttpRequest.BodyPublishers.ofString(it) } ?: HttpRequest.BodyPublishers.noBody()
        val request = HttpRequest.newBuilder(URI(url)).method(method, publisher)
        headers.forEach { (name, value) -> request.header(name, value) }
        val response = client.sendAsync(request.build(), BodyHandlers.ofString()).await()
        return HttpResponse(response.statusCode(), response.body().ifEmpty { null })
    }
}
