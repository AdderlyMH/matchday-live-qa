package org.matchday.live

import org.junit.Test
import org.matchday.live.core.MatchSettings
import kotlin.test.assertEquals
import kotlin.test.assertNull

class AppConfigTest {
    private fun extras(vararg pairs: Pair<String, String>): (String) -> String? = mapOf(*pairs)::get

    @Test
    fun `defaults are the emulator host and member-a`() {
        assertEquals(AppConfig("member-a", "http://10.0.2.2:4000", "http://10.0.2.2:4100"), AppConfig.fromExtras(extras()))
        assertEquals(MatchSettings("member-a", "http://10.0.2.2:4000", "http://10.0.2.2:4100"), AppConfig().toSettings())
    }

    @Test
    fun `reads the live_url, vote_url and member extras and drops trailing slashes`() {
        val config =
            AppConfig.fromExtras(
                extras("live_url" to "http://127.0.0.1:4000/", "vote_url" to "https://vote.example.test/base//", "member" to "member-b"),
            )
        assertEquals(AppConfig("member-b", "http://127.0.0.1:4000", "https://vote.example.test/base"), config)
    }

    @Test
    fun `an invalid extra falls back to its default`() {
        val cases =
            listOf(
                "member" to "",
                "member" to "has space",
                "member" to "m".repeat(65),
                "member" to "é",
                "live_url" to "javascript:alert(1)",
                "live_url" to "//evil.test",
                "live_url" to "ftp://x",
                "live_url" to "http://",
                "vote_url" to "http://host/path?q=1",
                "vote_url" to "http://host name",
            )
        for ((key, value) in cases) {
            assertEquals(AppConfig(), AppConfig.fromExtras(extras(key to value)), "$key=$value")
        }
    }

    @Test
    fun `a 64-character member with every allowed character is accepted`() {
        val member = "Ab0._:-" + "x".repeat(57)
        assertEquals(member, AppConfig.fromExtras(extras("member" to member)).member)
    }

    @Test
    fun `the debug AppGraph base URL overrides win over extras, and an invalid override is ignored`() {
        val fromExtras = AppConfig.fromExtras(extras("live_url" to "http://10.0.2.2:4000"))
        assertEquals("http://127.0.0.1:9000", fromExtras.withOverrides("http://127.0.0.1:9000/", null).liveUrl)
        assertEquals("http://10.0.2.2:4100", fromExtras.withOverrides(null, null).voteUrl)
        assertEquals("http://10.0.2.2:4100", fromExtras.withOverrides(null, "not a url").voteUrl)
        assertNull(AppConfig.baseUrl("ws://10.0.2.2:4000"))
    }
}
