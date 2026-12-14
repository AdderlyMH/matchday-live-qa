package org.matchday.live

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import org.matchday.live.ui.MatchScreen
import org.matchday.live.ui.MatchdayTheme

/**
 * The match screen. Optional intent extras: `live_url`, `vote_url`, `member`
 * (see [AppConfig]); in the debug build an instrumented test can also replace
 * the [AppGraph] first.
 */
class MainActivity : ComponentActivity() {
    private val viewModel: MatchViewModel by viewModels {
        val graph = AppGraphs.current()
        val config = AppConfig.fromExtras { intent.getStringExtra(it) }.withOverrides(graph.liveUrl, graph.voteUrl)
        MatchViewModel.factory(config, graph)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MatchdayTheme {
                MatchScreen(viewModel)
            }
        }
    }
}
