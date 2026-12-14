package org.matchday.live.core

import kotlinx.serialization.json.JsonPrimitive
import java.io.IOException
import java.net.URLEncoder

/** Where the app connects, and who votes. */
data class MatchSettings(
    val member: String,
    /** live-sim base URL, http(s), no trailing slash. */
    val liveUrl: String,
    /** vote-service base URL, http(s), no trailing slash. */
    val voteUrl: String,
)

/** HTTP calls to live-sim and vote-service over an injected [HttpTransport]. */
class MatchApi(
    private val settings: MatchSettings,
    private val http: HttpTransport,
) : SendVote {
    private suspend fun getLive(path: String): String? {
        val response = http.request("GET", settings.liveUrl + path)
        if (response.status !in 200..299) throw IOException("GET $path: ${response.status}")
        return response.body
    }

    /** live-sim `GET /polls`: every poll's configuration, before its poll_open arrives (R-01). */
    suspend fun getPolls(): List<PollConfigWire> =
        parsePollsResponse(getLive("/polls")) ?: throw IOException("GET /polls: unreadable body")

    /** live-sim `GET /time`: server virtual time and clock mode (R-05). */
    suspend fun getTime(): TimeResponse =
        parseTimeResponse(getLive("/time")) ?: throw IOException("GET /time: unreadable body")

    /** vote-service `POST /polls/:id/votes`. */
    override suspend fun send(request: VoteRequest): VoteResponse {
        val pollPath = URLEncoder.encode(request.pollId, Charsets.UTF_8.name()).replace("+", "%20")
        val body = """{"member_id":${jsonString(request.memberId)},"option_id":${jsonString(request.optionId)}}"""
        val response =
            http.request(
                method = "POST",
                url = "${settings.voteUrl}/polls/$pollPath/votes",
                headers = mapOf("content-type" to "application/json", "Idempotency-Key" to request.idempotencyKey),
                body = body,
            )
        return VoteResponse(response.status, response.body)
    }
}

/** [value] as a JSON string literal, quotes and escapes included. */
private fun jsonString(value: String): String = JsonPrimitive(value).toString()

/**
 * Makes one Idempotency-Key per poll: `<member>.<poll>.<128 random bits in hex>`,
 * at most 200 visible ASCII characters (vote-service's rule). [random] fills
 * the array with random bytes (SecureRandom in the app).
 */
fun createKeyMaker(
    member: String,
    random: (ByteArray) -> Unit,
): (String) -> String =
    { pollId ->
        val bytes = ByteArray(16)
        random(bytes)
        val hex = bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }
        val prefix =
            "$member.$pollId"
                .map { if (it.code in 0x21..0x7e) it else '_' }
                .joinToString("")
                .take(200 - 33)
        "$prefix.$hex"
    }
