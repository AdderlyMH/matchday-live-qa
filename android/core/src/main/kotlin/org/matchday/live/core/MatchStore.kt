package org.matchday.live.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The whole client without Android (a port of tv-web's app-store): the live
 * and vote clients, the game-state reducer, the server clock, one vote flow per
 * poll, and the focus plan. The Compose screen collects [state] and draws it.
 *
 * One live batch = one state change = one new [state] value, so a batch is
 * drawn in one frame (R-01). Not thread-safe: every call runs on the
 * scheduler's thread (the main thread in the app).
 */
class MatchStore(
    private val settings: MatchSettings,
    liveTransport: LiveTransport,
    http: HttpTransport,
    private val scheduler: Scheduler,
    monotonic: MonotonicClock,
    /** Makes an Idempotency-Key for a poll. */
    private val newKey: (String) -> String,
) {
    private val api = MatchApi(settings, http)
    private val clock = ServerClock(monotonic)
    private val live: LiveClient
    private val votes: VoteClient
    private var game = GameState.INITIAL
    private var tallies: TallyState = emptyMap()
    private var voteStatuses: Map<String, VoteStatus> = emptyMap()
    private val flows = LinkedHashMap<String, VoteFlow>()
    private val dismissed = HashSet<String>()
    private var liveStatus = ConnectionStatus.CONNECTING
    private var voteStatus = ConnectionStatus.CONNECTING
    private var focus = FocusPlan.FALLBACK
    private var layout = FocusPlan.Layout.EMPTY
    private var announcement = ""
    private var running = false
    private var cancelTimeRequest: Cancel? = null
    private var cancelTimeSync: Cancel? = null
    private var cancelTick: Cancel? = null
    private val configsRequested = HashSet<String>()
    private val mutableState: MutableStateFlow<UiState>

    /** The screen. A new value per change; equal values are not emitted again. */
    val state: StateFlow<UiState>

    init {
        live =
            LiveClient(
                url = toWebSocketUrl(settings.liveUrl, "/live"),
                transport = liveTransport,
                scheduler = scheduler,
                prepare = { loadConfigs() },
                onBatch = { applyBatch(it) },
                onStatus = {
                    liveStatus = it
                    refresh()
                },
            )
        votes =
            VoteClient(
                url = toWebSocketUrl(settings.voteUrl, "/live"),
                transport = liveTransport,
                scheduler = scheduler,
                onTallies = {
                    tallies = it
                    refresh()
                },
                onStatus = {
                    voteStatus = it
                    refresh()
                },
            )
        mutableState = MutableStateFlow(compute(null))
        state = mutableState.asStateFlow()
    }

    // ------------------------------------------------------------ lifecycle

    fun start() {
        if (running) return
        running = true
        live.start()
        votes.start()
        syncTime()
    }

    fun stop() {
        running = false
        live.stop()
        votes.stop()
        cancelTimeRequest?.cancel()
        cancelTimeSync?.cancel()
        cancelTick?.cancel()
        cancelTimeRequest = null
        cancelTimeSync = null
        cancelTick = null
        flows.values.forEach { it.dispose() }
    }

    // ------------------------------------------------------------ input

    /** Activates an element by its shared id (a tap, or OK on a hardware keyboard or D-pad). */
    fun activate(id: String) {
        activateId(id)
        refresh()
    }

    /**
     * System Back on the match screen. It never leaves the screen (FOCUS-001):
     * it closes the poll results if they are showing, and otherwise does nothing.
     * Always returns true: Back is consumed.
     */
    fun back(): Boolean {
        val poll = state.value.poll
        if (poll != null && poll.phase == PollPanelPhase.RESULTS) activate(ElementIds.POLL_DISMISS)
        return true
    }

    /** The screen reports where focus really is (the member moved it with a D-pad or keyboard). */
    fun focusMoved(id: String) {
        if (id == focus) return
        focus = id
        refresh()
    }

    private fun activateId(id: String) {
        val poll = state.value.poll ?: return
        if (id == ElementIds.POLL_DISMISS && poll.phase == PollPanelPhase.RESULTS) {
            dismissed.add(poll.id)
            focus = FocusPlan.FALLBACK
            return
        }
        val option = poll.options.firstOrNull { ElementIds.pollOption(it.id) == id } ?: return
        if (poll.selectable) flowFor(poll.id).vote(option.id)
    }

    // ------------------------------------------------------------ state changes

    private fun applyBatch(batch: LiveBatch) {
        // Connected from the batch that paints the first snapshot: one state change, one frame.
        if (batch.connected == true) liveStatus = ConnectionStatus.CONNECTED
        var next = game
        val snapshot = batch.snapshot
        if (snapshot != null) {
            if (snapshot.reset || snapshot.snapshot.run != next.run) newRun()
            next = reduceGame(next, GameAction.ApplySnapshot(snapshot.snapshot, snapshot.reset))
            clock.sync(snapshot.snapshot.virtualMs)
        }
        val goals =
            batch.events.mapNotNull { e ->
                if (e.seq > next.appliedSeq) toKnownEvent(e) as? KnownEvent.Goal else null
            }
        if (batch.events.isNotEmpty()) {
            next = reduceGame(next, GameAction.ApplyEvents(batch.events))
            batch.events.forEach { clock.observe(it.at) }
        }
        game = next
        val m = next.match
        if (goals.isNotEmpty() && m != null) {
            val score = "${m.home.name} ${m.score.home}, ${m.away.name} ${m.score.away}."
            announcement =
                goals.joinToString(" ") { g ->
                    val team = if (g.team == Side.HOME) m.home.name else m.away.name
                    val scorer = g.scorer?.let { ", $it" } ?: ""
                    "Goal for $team$scorer. $score"
                }
        }
        flows.values.forEach { it.setEnabled(pollsEnabled(next)) }
        requestMissingConfig()
        refresh()
    }

    private fun newRun() {
        flows.values.forEach { it.dispose() }
        flows.clear()
        voteStatuses = emptyMap()
        dismissed.clear()
        configsRequested.clear()
    }

    private fun flowFor(pollId: String): VoteFlow =
        flows.getOrPut(pollId) {
            VoteFlow(
                pollId = pollId,
                memberId = settings.member,
                sender = api,
                scheduler = scheduler,
                newKey = { newKey(pollId) },
                onChange = { status ->
                    voteStatuses = voteStatuses + (pollId to status)
                    refresh()
                },
            ).also { it.setEnabled(pollsEnabled(game)) }
        }

    private suspend fun loadConfigs() {
        val polls = api.getPolls()
        game = reduceGame(game, GameAction.ApplyPollConfigs(polls))
        refresh()
    }

    /** A poll opened that GET /polls did not list (should not happen): ask again, once per poll. */
    private fun requestMissingConfig() {
        val id = game.currentPollId ?: return
        if (game.pollConfigs.containsKey(id) || id in configsRequested) return
        configsRequested.add(id)
        scheduler.launch {
            try {
                loadConfigs()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                configsRequested.remove(id)
            }
        }
    }

    private fun syncTime() {
        cancelTimeSync = null
        cancelTimeRequest =
            scheduler.launch {
                try {
                    val time = api.getTime()
                    if (running) {
                        clock.sync(
                            time.virtualMs,
                            if (time.mode ==
                                "realtime"
                            ) {
                                ClockMode.REALTIME
                            } else {
                                ClockMode.MANUAL
                            },
                        )
                        refresh()
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Tried again at the next sample.
                }
                if (running) cancelTimeSync = scheduler.schedule(TIME_SYNC_MS) { syncTime() }
            }
    }

    // ------------------------------------------------------------ view

    private fun compute(previous: UiState?): UiState {
        val view =
            buildUiState(
                ViewInput(
                    game = game,
                    tallies = tallies,
                    votes = voteStatuses,
                    dismissed = dismissed,
                    liveStatus = liveStatus,
                    voteStatus = voteStatus,
                    serverNowMs = clock.now(),
                ),
            )
        val nextLayout = FocusPlan.layoutOf(view)
        focus = FocusPlan.next(layout, nextLayout, focus)
        layout = nextLayout
        val poll = view.poll
        val previousPoll = previous?.poll
        if (poll != null && poll.phase == PollPanelPhase.OPEN &&
            (previousPoll?.id != poll.id || previousPoll.phase != PollPanelPhase.OPEN)
        ) {
            announcement = "Poll open: ${poll.question}"
        }
        return view.copy(focus = focus, announcement = announcement)
    }

    private fun refresh() {
        mutableState.value = compute(mutableState.value)
        scheduleTick()
    }

    private fun scheduleTick() {
        if (cancelTick != null || !running) return
        if (clock.mode != ClockMode.REALTIME || state.value.poll?.phase != PollPanelPhase.OPEN) return
        cancelTick =
            scheduler.schedule(COUNTDOWN_TICK_MS) {
                cancelTick = null
                refresh()
            }
    }

    companion object {
        /** How often server time is read from live-sim GET /time. */
        const val TIME_SYNC_MS = 1000L

        /** How often the countdown redraws in realtime mode while a poll is open. */
        const val COUNTDOWN_TICK_MS = 250L
    }
}
