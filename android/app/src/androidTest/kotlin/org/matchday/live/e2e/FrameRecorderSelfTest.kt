package org.matchday.live.e2e

import androidx.activity.ComponentActivity
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.matchday.live.e2e.harness.Env
import org.matchday.live.e2e.harness.FrameRecorder
import kotlin.test.assertTrue

/**
 * Proves the frame recorder can fail: a screen that breaks I1, I2 and I3 on
 * purpose must be reported, read from the real semantics tree on real frames.
 * (The scenario tests end with the recorder asserted clean; a recorder that
 * never fails would make that check worthless.)
 */
@RunWith(AndroidJUnit4::class)
class FrameRecorderSelfTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun recorderReportsBothOverlaysLostFocusAndDuplicateFeedItems() {
        val recorder = FrameRecorder()
        compose.setContent {
            Column {
                Text("ad", Modifier.testTag("ad-overlay"))
                Text("poll", Modifier.testTag("poll-panel"))
                Text("item", Modifier.testTag("feed-item--evt-0002"))
                Text("item again", Modifier.testTag("feed-item--evt-0002"))
                Text("nothing focused", Modifier.size(48.dp).testTag("feed-list").focusable())
            }
        }
        recorder.ready = true
        recorder.start()
        try {
            compose.waitUntil(Env.WAIT_MS) { recorder.framesSampled() >= 2 }
        } finally {
            recorder.stop()
        }
        val found = recorder.violations()
        assertTrue(found.any { it.contains("I1 ad-overlay and poll-panel") }, "I1 reported: $found")
        assertTrue(found.any { it.contains("I2 no element has focus") }, "I2 reported: $found")
        assertTrue(found.any { it.contains("I3 feed-item--evt-0002 appears 2 times") }, "I3 reported: $found")
        val failed = runCatching { recorder.assertClean() }.exceptionOrNull()
        assertTrue(
            failed is IllegalStateException && failed.message!!.startsWith("frame invariants violated"),
            "assertClean fails: $failed",
        )
    }
}
