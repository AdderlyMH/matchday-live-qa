/// The whole client without UI (a port of android/core MatchStore.kt, itself a
/// port of tv-web's app-store): the live and vote clients, the game-state
/// reducer, the server clock, one vote flow per poll, and the focus plan. The
/// SwiftUI screen (phase 4B) observes `state` and draws it.
///
/// One live batch = one state change = one new `state` value, so a batch is
/// drawn in one frame (R-01). Not thread-safe: every call runs on the
/// scheduler's thread (the main thread in the app).
public final class MatchStore {
  /// How often server time is read from live-sim GET /time.
  public static let timeSyncMs = 1000
  /// How often the countdown redraws in realtime mode while a poll is open.
  public static let countdownTickMs = 250

  private let settings: MatchSettings
  private let scheduler: any Scheduler
  private let newKey: (String) -> String
  private let api: MatchApi
  private let clock: ServerClock
  private var live: LiveClient!
  private var votes: VoteClient!
  private var game = GameState.initial
  private var tallies: TallyState = [:]
  private var voteStatuses: [String: VoteStatus] = [:]
  private var flows: [String: VoteFlow] = [:]
  private var dismissed: Set<String> = []
  private var liveStatus = ConnectionStatus.connecting
  private var voteStatus = ConnectionStatus.connecting
  private var focus = FocusPlan.fallback
  private var layout = FocusPlan.Layout.empty
  private var announcement = ""
  private var running = false
  /// Identifies the running GET /time; a late answer from before a stop is ignored.
  private var timeRequest = 0
  private var cancelTimeSync: Cancel?
  private var cancelTick: Cancel?
  private var configsRequested: Set<String> = []
  private var observers: [(UiState) -> Void] = []

  /// The screen. A new value per change; an equal value is not published again.
  public private(set) var state = UiState()

  /// The server time the screen is drawn with (the countdown and the match
  /// clock): nil before the first sample. The phase 7B debug hook shows it.
  public var serverNowMs: Int? { clock.now() }

  public init(
    settings: MatchSettings,
    liveTransport: any LiveTransport,
    http: any HttpTransport,
    scheduler: any Scheduler,
    monotonic: @escaping MonotonicClock,
    /// Makes an Idempotency-Key for a poll.
    newKey: @escaping (String) -> String
  ) {
    self.settings = settings
    self.scheduler = scheduler
    self.newKey = newKey
    api = MatchApi(settings: settings, http: http)
    clock = ServerClock(monotonic: monotonic)
    live = LiveClient(
      url: toWebSocketUrl(settings.liveUrl, "/live"),
      transport: liveTransport,
      scheduler: scheduler,
      onBatch: { [weak self] in self?.applyBatch($0) },
      onStatus: { [weak self] status in
        guard let self else { return }
        liveStatus = status
        refresh()
      },
      prepare: { [weak self] done in
        guard let self else { return }
        loadConfigs(done)
      }
    )
    votes = VoteClient(
      url: toWebSocketUrl(settings.voteUrl, "/live"),
      transport: liveTransport,
      scheduler: scheduler,
      onTallies: { [weak self] in
        guard let self else { return }
        tallies = $0
        refresh()
      },
      onStatus: { [weak self] status in
        guard let self else { return }
        voteStatus = status
        refresh()
      }
    )
    state = compute(previous: nil)
  }

  /// Calls [observer] with every new state (not the current one), in order.
  public func observe(_ observer: @escaping (UiState) -> Void) {
    observers.append(observer)
  }

  // MARK: lifecycle

  public func start() {
    if running { return }
    running = true
    live.start()
    votes.start()
    syncTime()
  }

  public func stop() {
    running = false
    live.stop()
    votes.stop()
    timeRequest += 1
    cancelTimeSync?.cancel()
    cancelTick?.cancel()
    cancelTimeSync = nil
    cancelTick = nil
    for flow in flows.values { flow.dispose() }
  }

  // MARK: input

  /// Activates an element by its shared id (a tap, or OK on a hardware keyboard).
  public func activate(_ id: String) {
    activateId(id)
    refresh()
  }

  /// Back on the match screen. It never leaves the screen (FOCUS-001): it
  /// closes the poll results if they are showing, and otherwise does nothing.
  /// Always returns true: Back is consumed.
  @discardableResult
  public func back() -> Bool {
    if let poll = state.poll, poll.phase == .results { activate(ElementIds.pollDismiss) }
    return true
  }

  /// The screen reports where focus really is (the member moved it).
  public func focusMoved(_ id: String) {
    if id == focus { return }
    focus = id
    refresh()
  }

  private func activateId(_ id: String) {
    guard let poll = state.poll else { return }
    if id == ElementIds.pollDismiss && poll.phase == .results {
      dismissed.insert(poll.id)
      focus = FocusPlan.fallback
      return
    }
    guard let option = poll.options.first(where: { ElementIds.pollOption($0.id) == id }) else { return }
    if poll.selectable { flowFor(poll.id).vote(option.id) }
  }

  // MARK: state changes

  private func applyBatch(_ batch: LiveBatch) {
    // Connected from the batch that paints the first snapshot: one state change, one frame.
    if batch.connected == true { liveStatus = .connected }
    var next = game
    if let snapshot = batch.snapshot {
      if snapshot.reset || snapshot.snapshot.run != next.run { newRun() }
      next = reduceGame(next, .applySnapshot(snapshot.snapshot, reset: snapshot.reset))
      clock.sync(snapshot.snapshot.virtualMs)
    }
    let applied = next.appliedSeq
    let goals: [(team: Side, scorer: String?)] = batch.events.compactMap { e in
      guard e.seq > applied, case .goal(_, let team, let scorer)? = toKnownEvent(e) else { return nil }
      return (team, scorer)
    }
    if !batch.events.isEmpty {
      next = reduceGame(next, .applyEvents(batch.events))
      for e in batch.events { clock.observe(e.at) }
    }
    game = next
    if !goals.isEmpty, let m = next.match {
      let score = "\(m.home.name) \(m.score.home), \(m.away.name) \(m.score.away)."
      announcement = goals.map { g in
        let team = g.team == .home ? m.home.name : m.away.name
        let scorer = g.scorer.map { ", \($0)" } ?? ""
        return "Goal for \(team)\(scorer). \(score)"
      }.joined(separator: " ")
    }
    for flow in flows.values { flow.setEnabled(pollsEnabled(next)) }
    requestMissingConfig()
    refresh()
  }

  private func newRun() {
    for flow in flows.values { flow.dispose() }
    flows.removeAll()
    voteStatuses = [:]
    dismissed.removeAll()
    configsRequested.removeAll()
  }

  private func flowFor(_ pollId: String) -> VoteFlow {
    if let flow = flows[pollId] { return flow }
    let flow = VoteFlow(
      pollId: pollId,
      memberId: settings.member,
      sender: api,
      scheduler: scheduler,
      newKey: { [newKey] in newKey(pollId) },
      onChange: { [weak self] status in
        guard let self else { return }
        voteStatuses[pollId] = status
        refresh()
      }
    )
    flow.setEnabled(pollsEnabled(game))
    flows[pollId] = flow
    return flow
  }

  /// GET /polls into the game state. [done] says whether it worked.
  private func loadConfigs(_ done: @escaping (Bool) -> Void) {
    api.getPolls { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let polls):
        game = reduceGame(game, .applyPollConfigs(polls))
        refresh()
        done(true)
      case .failure:
        done(false)
      }
    }
  }

  /// A poll opened that GET /polls did not list (should not happen): ask again, once per poll.
  private func requestMissingConfig() {
    guard let id = game.currentPollId, game.pollConfigs[id] == nil, !configsRequested.contains(id) else { return }
    configsRequested.insert(id)
    loadConfigs { [weak self] ok in
      if !ok { self?.configsRequested.remove(id) }
    }
  }

  private func syncTime() {
    cancelTimeSync = nil
    timeRequest += 1
    let token = timeRequest
    api.getTime { [weak self] result in
      guard let self, token == timeRequest, running else { return }
      if case .success(let time) = result {
        clock.sync(time.virtualMs, mode: time.mode == "realtime" ? .realtime : .manual)
        refresh()
      }
      // A failure is tried again at the next sample.
      cancelTimeSync = scheduler.schedule(afterMs: Self.timeSyncMs) { [weak self] in self?.syncTime() }
    }
  }

  // MARK: view

  private func compute(previous: UiState?) -> UiState {
    var view = buildUiState(
      ViewInput(
        game: game,
        tallies: tallies,
        votes: voteStatuses,
        dismissed: dismissed,
        liveStatus: liveStatus,
        voteStatus: voteStatus,
        serverNowMs: clock.now()
      )
    )
    let nextLayout = FocusPlan.layoutOf(view)
    focus = FocusPlan.next(prev: layout, next: nextLayout, focus: focus)
    layout = nextLayout
    if let poll = view.poll, poll.phase == .open,
      previous?.poll?.id != poll.id || previous?.poll?.phase != .open
    {
      announcement = "Poll open: \(poll.question)"
    }
    view.focus = focus
    view.announcement = announcement
    return view
  }

  private func refresh() {
    let next = compute(previous: state)
    if next != state {
      state = next
      for observer in observers { observer(next) }
    }
    scheduleTick()
  }

  private func scheduleTick() {
    if cancelTick != nil || !running { return }
    if clock.mode != .realtime || state.poll?.phase != .open { return }
    cancelTick = scheduler.schedule(afterMs: Self.countdownTickMs) { [weak self] in
      guard let self else { return }
      cancelTick = nil
      refresh()
    }
  }
}
