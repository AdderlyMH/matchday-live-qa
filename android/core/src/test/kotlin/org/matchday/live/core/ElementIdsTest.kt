package org.matchday.live.core

import org.junit.Test
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The app's ElementIds must match test-plan/element-ids.md, the source of truth
 * for shared element ids, so the two cannot drift: every id the table lists for
 * android (`all`, or a platforms cell that names `and`) is in ElementIds with
 * the same text, and ElementIds has no id the table does not list for android.
 */
class ElementIdsTest {
    private val table: List<Pair<String, String>> by lazy {
        val path = System.getProperty("matchday.elementIds") ?: error("matchday.elementIds not set")
        val row = Regex("""^\|\s*`([^`]+)`\s*\|.*\|\s*([^|]+?)\s*\|\s*$""")
        File(path).readLines().mapNotNull { line -> row.find(line)?.let { it.groupValues[1] to it.groupValues[2] } }
    }

    private fun forAndroid(platforms: String): Boolean = platforms == "all" || Regex("""\band\b""").containsMatchIn(platforms)

    @Test
    fun `the table is found and read`() {
        assertTrue(table.size >= 20, "expected the element id table, got $table")
        assertTrue(table.any { it.first == "app-root" && it.second == "all" })
    }

    @Test
    fun `R-11 ElementIds has exactly the ids the shared table lists for android, with the same text`() {
        val expected = table.filter { forAndroid(it.second) }.map { it.first }.toSortedSet()
        assertEquals(expected, ElementIds.all.toSortedSet())
    }

    @Test
    fun `keyed ids fill in the key after a double hyphen`() {
        assertEquals("feed-item--evt-0002", ElementIds.feedItem("evt-0002"))
        assertEquals("poll-option--option-b", ElementIds.pollOption("option-b"))
        assertEquals("poll-count--option-b", ElementIds.pollCount("option-b"))
    }
}
