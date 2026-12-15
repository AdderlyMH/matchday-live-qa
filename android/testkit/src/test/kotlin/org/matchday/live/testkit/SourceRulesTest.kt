package org.matchday.live.testkit

import org.junit.Test
import java.io.File
import java.nio.file.Files
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SourceRulesTest {
    private val scenarios = mapOf("VOTE-003" to listOf("tv-web", "android", "ios"), "AXE-001" to listOf("tv-web"))

    private fun names(source: String) = ScenarioNames.check(mapOf("T.kt" to source), scenarios)

    @Test
    fun `a test whose name and annotation agree passes, with or without an arrival suffix`() {
        val source =
            """
            class T {
                @Test
                @Scenario("VOTE-003")
                fun VOTE_003_pollOpensExactlyAsAdBreakEnds__a() {}

                @Scenario("VOTE-003")
                @Test
                fun VOTE_003_pollOpensExactlyAsAdBreakEnds__b() = run {}

                @Test
                fun recorderCatchesBothOverlays() {}
            }
            """.trimIndent()
        assertEquals(emptyList(), names(source))
    }

    @Test
    fun `an annotation and a name that disagree fail`() {
        val source =
            """
            @Test
            @Scenario("VOTE-003")
            fun VOTE_001_wrong() {}
            """.trimIndent()
        assertEquals(listOf("T.kt:3 VOTE_001_wrong: @Scenario(\"VOTE-003\") but the name says VOTE-001"), names(source))
    }

    @Test
    fun `a scenario test with no annotation fails, and so does an annotated test without the id in its name`() {
        val source =
            """
            @Test
            fun VOTE_003_noAnnotation__a() {}

            @Test
            @Scenario("VOTE-003")
            fun pollOpens() {}
            """.trimIndent()
        assertEquals(
            listOf(
                "T.kt:2 VOTE_003_noAnnotation__a: the name says VOTE-003 but there is no @Scenario annotation",
                "T.kt:6 pollOpens: @Scenario(\"VOTE-003\") but the name does not start with VOTE_003_",
            ),
            names(source),
        )
    }

    @Test
    fun `a fully qualified test annotation counts as a test too`() {
        val source =
            """
            @org.junit.Test
            fun VOTE_003_qualified__a() {}
            """.trimIndent()
        assertEquals(listOf("T.kt:2 VOTE_003_qualified__a: the name says VOTE-003 but there is no @Scenario annotation"), names(source))
    }

    @Test
    fun `an unknown scenario or one that does not list android fails`() {
        val source =
            """
            @Test
            @Scenario("VOTE-999")
            fun VOTE_999_ghost() {}

            @Test
            @Scenario("AXE-001")
            fun AXE_001_webOnly() {}
            """.trimIndent()
        assertEquals(
            listOf(
                "T.kt:3 VOTE_999_ghost: VOTE-999 is not in test-plan/scenarios",
                "T.kt:7 AXE_001_webOnly: AXE-001 does not list android",
            ),
            names(source),
        )
    }

    @Test
    fun `fixed sleeps are found with their line, comments are not`() {
        val source =
            """
            fun a() { Thread.sleep(100) }
            fun b() { SystemClock.sleep(5) }
            suspend fun c() { delay(10) }
            // Thread.sleep is banned (a comment is fine)
            fun d() { delayed(1); redelay(2) }
            """.trimIndent()
        assertEquals(
            listOf("S.kt:1 Thread.sleep", "S.kt:2 SystemClock.sleep", "S.kt:3 delay("),
            NoFixedSleeps.check(mapOf("S.kt" to source)),
        )
    }

    @Test
    fun `scenario platforms are read from the scenario files`() {
        val dir = Files.createTempDirectory("scenarios").toFile()
        File(dir, "VOTE-003.yaml").writeText("id: VOTE-003\npriority: P0\nplatforms: [tv-web, android, ios]\n")
        File(dir, "AXE-001.yaml").writeText("id: AXE-001\nplatforms: [tv-web]\n")
        assertEquals(mapOf("VOTE-003" to listOf("tv-web", "android", "ios"), "AXE-001" to listOf("tv-web")), ScenarioNames.readScenarios(dir))
        dir.deleteRecursively()
    }

    @Test
    fun `the command line entry points return 0 when clean and 1 with problems, and print them`() {
        val dir = Files.createTempDirectory("rules").toFile()
        val src = File(dir, "src").apply { mkdirs() }
        val plan = File(dir, "scenarios").apply { mkdirs() }
        File(plan, "VOTE-003.yaml").writeText("id: VOTE-003\nplatforms: [android]\n")
        File(src, "Ok.kt").writeText("@Test\n@Scenario(\"VOTE-003\")\nfun VOTE_003_x__a() {}\n")
        val out = StringBuilder()
        assertEquals(0, SourceRules.run(arrayOf("names", src.path, plan.path)) { out.appendLine(it) })
        assertEquals(0, SourceRules.run(arrayOf("sleeps", src.path)) { out.appendLine(it) })
        File(src, "Bad.kt").writeText("fun x() { Thread.sleep(1) }\n@Test\nfun VOTE_003_y() {}\n")
        assertEquals(1, SourceRules.run(arrayOf("names", src.path, plan.path)) { out.appendLine(it) })
        assertEquals(1, SourceRules.run(arrayOf("sleeps", src.path)) { out.appendLine(it) })
        assertEquals(2, SourceRules.run(arrayOf("what")) { out.appendLine(it) })
        val text = out.toString()
        assertTrue(text.contains("verifyScenarioNames: OK (1 scenario test"))
        assertTrue(text.contains("Bad.kt:3 VOTE_003_y: the name says VOTE-003 but there is no @Scenario annotation"))
        assertTrue(text.contains("Bad.kt:1 Thread.sleep"))
        dir.deleteRecursively()
    }
}
