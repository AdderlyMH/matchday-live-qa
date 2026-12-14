package org.matchday.live.core

import org.junit.Test
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ServerClockTest {
    private var mono = 1_000_000L // the device's monotonic clock: any origin
    private val clock = ServerClock { mono }

    @Test
    fun `knows no time before the first sample`() {
        assertNull(clock.now())
    }

    @Test
    fun `R-05 manual mode is frozen at the last server time, whatever the device clock does`() {
        clock.sync(12_000, ClockMode.MANUAL)
        mono += 60_000
        assertEquals(12_000, clock.now())
        assertEquals(ClockMode.MANUAL, clock.mode)
    }

    @Test
    fun `R-05 realtime mode adds the monotonic time elapsed since the last sample`() {
        clock.sync(12_000, ClockMode.REALTIME)
        mono += 1500
        assertEquals(13_500, clock.now())
        clock.sync(14_000) // a new sample keeps the mode and rebases
        mono += 250
        assertEquals(14_250, clock.now())
        mono -= 10_000 // a monotonic clock that went back never moves server time back
        assertEquals(14_000, clock.now())
    }

    @Test
    fun `R-05 the device wall clock is never read by any main source file`() {
        val sources = File(System.getProperty("matchday.mainSources") ?: error("matchday.mainSources not set"))
        val files = sources.walkTopDown().filter { it.extension == "kt" }.toList()
        assertTrue(files.size > 5, "main sources not found in $sources")
        val wallClock = Regex("""System\.currentTimeMillis|Instant\.now|Clock\.system|LocalDateTime\.now|java\.util\.Date|Calendar\.getInstance""")
        val offenders = files.filter { wallClock.containsMatchIn(it.readText()) }.map { it.name }
        assertEquals(emptyList(), offenders)
    }

    @Test
    fun `observe (an event time) only moves forward and sync (a server sample) may go back for a new run`() {
        clock.observe(5000)
        assertEquals(5000, clock.now())
        clock.observe(4000)
        assertEquals(5000, clock.now())
        clock.sync(0)
        assertEquals(0, clock.now())
    }

    @Test
    fun `timeLeftMs counts to closes_at by the server clock and never goes below 0`() {
        assertEquals(28_000, timeLeftMs(30_000, 2_000))
        assertEquals(0, timeLeftMs(30_000, 31_000))
        assertNull(timeLeftMs(null, 2_000))
        assertNull(timeLeftMs(30_000, null))
    }

    @Test
    fun `formatCountdown is whole seconds rounded up`() {
        mapOf(
            30_000L to "0:30",
            29_001L to "0:30",
            29_000L to "0:29",
            1L to "0:01",
            0L to "0:00",
            95_000L to "1:35",
            null to "--:--",
        ).forEach { (ms, text) -> assertEquals(text, formatCountdown(ms), "$ms") }
    }
}
