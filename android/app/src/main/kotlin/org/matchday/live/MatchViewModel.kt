package org.matchday.live

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.StateFlow
import org.matchday.live.core.MatchStore
import org.matchday.live.core.UiState
import org.matchday.live.core.createKeyMaker
import org.matchday.live.net.OkHttpHttpTransport
import org.matchday.live.net.OkHttpLiveTransport
import java.security.SecureRandom

/**
 * Holds the MatchStore for the screen's lifetime (it survives rotation) and
 * exposes its UiState. Every call runs on the main thread, which is also the
 * store's thread ([AppGraph.dispatcher]).
 */
class MatchViewModel(
    config: AppConfig,
    graph: AppGraph,
) : ViewModel() {
    private val scope = CoroutineScope(SupervisorJob() + graph.dispatcher)
    private val client = graph.httpClientBuilder().build()
    private val random = SecureRandom()
    private val store =
        MatchStore(
            settings = config.toSettings(),
            liveTransport = OkHttpLiveTransport(client, scope, graph.liveMessageTap),
            http = OkHttpHttpTransport(client),
            scheduler = graph.schedulerFactory(scope),
            monotonic = graph.monotonic,
            newKey = createKeyMaker(config.member) { random.nextBytes(it) },
        )

    val state: StateFlow<UiState> = store.state

    init {
        store.start()
    }

    fun activate(id: String) = store.activate(id)

    fun back(): Boolean = store.back()

    fun focusMoved(id: String) = store.focusMoved(id)

    override fun onCleared() {
        store.stop()
        scope.cancel()
    }

    companion object {
        fun factory(
            config: AppConfig,
            graph: AppGraph,
        ): ViewModelProvider.Factory =
            viewModelFactory {
                initializer { MatchViewModel(config, graph) }
            }
    }
}
