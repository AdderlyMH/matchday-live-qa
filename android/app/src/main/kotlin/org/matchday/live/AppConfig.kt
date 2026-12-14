package org.matchday.live

import org.matchday.live.core.MatchSettings

/**
 * Where the app connects and who votes. Defaults suit the Android emulator,
 * where 10.0.2.2 is the host machine running the Compose stack. MainActivity
 * reads the optional intent extras [EXTRA_LIVE_URL], [EXTRA_VOTE_URL] and
 * [EXTRA_MEMBER]; an invalid value falls back to its default (as tv-web's
 * query settings do).
 */
data class AppConfig(
    val member: String = DEFAULT_MEMBER,
    val liveUrl: String = DEFAULT_LIVE_URL,
    val voteUrl: String = DEFAULT_VOTE_URL,
) {
    fun toSettings(): MatchSettings = MatchSettings(member, liveUrl, voteUrl)

    /** Applies the debug AppGraph's base URL overrides, if any. */
    fun withOverrides(
        liveUrl: String?,
        voteUrl: String?,
    ): AppConfig =
        copy(
            liveUrl = liveUrl?.let { baseUrl(it) } ?: this.liveUrl,
            voteUrl = voteUrl?.let { baseUrl(it) } ?: this.voteUrl,
        )

    companion object {
        const val EXTRA_LIVE_URL = "live_url"
        const val EXTRA_VOTE_URL = "vote_url"
        const val EXTRA_MEMBER = "member"

        const val DEFAULT_MEMBER = "member-a"
        const val DEFAULT_LIVE_URL = "http://10.0.2.2:4000"
        const val DEFAULT_VOTE_URL = "http://10.0.2.2:4100"

        /** The member id rule vote-service accepts: 1-64 letters, digits or . _ : - */
        private val MEMBER = Regex("^[A-Za-z0-9._:-]{1,64}$")

        /** An http(s) URL with a host and no spaces, query or fragment. */
        private val BASE = Regex("^https?://[^/\\s?#]+(/[^\\s?#]*)?$")

        /** A base URL without trailing slashes, or null if it is not an http(s) URL. */
        fun baseUrl(value: String): String? = value.takeIf { BASE.matches(it) }?.trimEnd('/')

        /** Reads the intent extras through [extra] (Intent.getStringExtra in the app). */
        fun fromExtras(extra: (String) -> String?): AppConfig =
            AppConfig(
                member = extra(EXTRA_MEMBER)?.takeIf { MEMBER.matches(it) } ?: DEFAULT_MEMBER,
                liveUrl = extra(EXTRA_LIVE_URL)?.let(::baseUrl) ?: DEFAULT_LIVE_URL,
                voteUrl = extra(EXTRA_VOTE_URL)?.let(::baseUrl) ?: DEFAULT_VOTE_URL,
            )
    }
}
