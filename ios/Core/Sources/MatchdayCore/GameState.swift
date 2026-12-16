// The client's match state as a pure reducer: a snapshot, then events in seq
// order (a port of android/core GameState.kt). Ordering and dedupe across
// messages belong to LiveClient; the reducer still ignores any event at or
// below the applied seq, so applying a batch twice changes nothing (R-04).
// Every value is a value type.

public struct PollConfig: Sendable, Equatable {
  public var id: String
  public var question: String
  public var options: [PollOption]
  /// nil when only known from a snapshot of a closed poll.
  public var durationMs: Int?
}

public enum PollPhase: Sendable, Equatable {
  case notOpen, open, closed
}

public struct PollRuntime: Sendable, Equatable {
  public var phase: PollPhase
  public var openedAtMs: Int?
  /// The planned close while open (if the config is known), the actual close once closed.
  public var closesAtMs: Int?
}

public enum FeedKind: Sendable, Equatable {
  case kickOff, goal, halfTime, fullTime, adBreakStart, adBreakEnd, pollOpen, pollClose
}

public struct FeedItem: Sendable, Equatable {
  /// The event id: the stable key (feed-item--<id>).
  public var id: String
  public var seq: Int
  public var at: Int
  public var kind: FeedKind
  public var text: String

  public init(id: String, seq: Int, at: Int, kind: FeedKind, text: String) {
    self.id = id
    self.seq = seq
    self.at = at
    self.kind = kind
    self.text = text
  }
}

public struct MatchState: Sendable, Equatable {
  public var home: Team
  public var away: Team
  public var score: Score
  public var period: String
  /// Match clock value at server virtual time `clockAtMs`.
  public var clockMs: Int
  public var clockAtMs: Int
}

public struct GameState: Sendable, Equatable {
  public var run: Int?
  public var appliedSeq = 0
  /// Latest server virtual time seen in the feed (snapshot time or event time).
  public var serverTimeMs: Int?
  public var match: MatchState?
  public var adBreakActive = false
  public var pollConfigs: [String: PollConfig] = [:]
  public var polls: [String: PollRuntime] = [:]
  public var currentPollId: String?
  public var flags: [String: Bool] = [:]
  /// Newest first.
  public var feed: [FeedItem] = []

  public static let initial = GameState()
}

public enum GameAction: Sendable, Equatable {
  case applySnapshot(Snapshot, reset: Bool)
  case applyEvents([LiveEvent])
  case applyPollConfigs([PollConfigWire])
}

public let feedLimit = 50

private let runningPeriods: Set<String> = ["first_half", "second_half"]

public func reduceGame(_ state: GameState, _ action: GameAction) -> GameState {
  switch action {
  case .applySnapshot(let snapshot, let reset): applySnapshot(state, snapshot, reset)
  case .applyEvents(let events): events.reduce(state, applyEvent)
  case .applyPollConfigs(let polls): applyConfigs(state, polls)
  }
}

private func applySnapshot(_ state: GameState, _ s: Snapshot, _ reset: Bool) -> GameState {
  let sameRun = !reset && state.run == s.run
  var pollConfigs = state.pollConfigs
  var polls = sameRun ? state.polls : [:]
  let poll = s.poll
  if let id = poll.id {
    if pollConfigs[id] == nil, let question = poll.question {
      let open = poll.state == "open"
      var duration: Int?
      if open, let opened = poll.openedAtMs, let closes = poll.closesAtMs { duration = closes - opened }
      pollConfigs[id] = PollConfig(id: id, question: question, options: poll.options, durationMs: duration)
    }
    let phase: PollPhase =
      switch poll.state {
      case "open": .open
      case "closed": .closed
      default: .notOpen
      }
    polls[id] = PollRuntime(phase: phase, openedAtMs: poll.openedAtMs, closesAtMs: poll.closesAtMs)
  }
  return GameState(
    run: s.run,
    appliedSeq: s.lastSeq,
    serverTimeMs: s.virtualMs,
    match: MatchState(
      home: s.match.home,
      away: s.match.away,
      score: s.match.score,
      period: s.match.period,
      clockMs: s.match.matchClockMs,
      clockAtMs: s.virtualMs
    ),
    adBreakActive: s.adBreak.active,
    pollConfigs: pollConfigs,
    polls: polls,
    currentPollId: poll.id,
    flags: s.flags,
    feed: sameRun ? state.feed : []
  )
}

private func applyConfigs(_ state: GameState, _ list: [PollConfigWire]) -> GameState {
  var pollConfigs: [String: PollConfig] = [:]
  for wire in list {
    pollConfigs[wire.id] = PollConfig(
      id: wire.id,
      question: wire.question,
      options: wire.options,
      durationMs: wire.durationMs
    )
  }
  // An open poll whose close time was unknown gets it now.
  var polls = state.polls
  for (id, runtime) in state.polls {
    let waiting = runtime.phase == .open && runtime.closesAtMs == nil
    if waiting, let opened = runtime.openedAtMs, let duration = pollConfigs[id]?.durationMs {
      polls[id]?.closesAtMs = opened + duration
    }
  }
  var next = state
  next.pollConfigs = pollConfigs
  next.polls = polls
  return next
}

private func applyEvent(_ state: GameState, _ event: LiveEvent) -> GameState {
  if event.seq <= state.appliedSeq { return state }
  var next = state
  next.appliedSeq = event.seq
  next.serverTimeMs = max(state.serverTimeMs ?? event.at, event.at)
  // Unknown types still count their seq (R-08).
  guard let known = toKnownEvent(event), let match = next.match else { return next }
  return applyKnown(next, match, known)
}

private func addFeed(_ state: GameState, _ event: LiveEvent, _ kind: FeedKind, _ text: String) -> GameState {
  if state.feed.contains(where: { $0.id == event.id }) { return state }
  var next = state
  let item = FeedItem(id: event.id, seq: event.seq, at: event.at, kind: kind, text: text)
  next.feed = Array(([item] + state.feed).prefix(feedLimit))
  return next
}

/// The match clock value at server time [atMs].
private func clockAt(_ match: MatchState, _ atMs: Int) -> Int {
  let running = runningPeriods.contains(match.period)
  return match.clockMs + (running ? max(0, atMs - match.clockAtMs) : 0)
}

private func withPeriod(_ match: MatchState, _ period: String, _ at: Int, clockMs: Int? = nil) -> MatchState {
  var next = match
  next.period = period
  next.clockMs = clockMs ?? clockAt(match, at)
  next.clockAtMs = at
  return next
}

private func applyKnown(_ state: GameState, _ match: MatchState, _ known: KnownEvent) -> GameState {
  let event = known.event
  let at = event.at
  var next = state
  switch known {
  case .matchStart:
    next.match = withPeriod(match, "first_half", at, clockMs: 0)
    return addFeed(next, event, .kickOff, "Kick-off")
  case .halfTime:
    next.match = withPeriod(match, "half_time", at)
    return addFeed(next, event, .halfTime, "Half time")
  case .matchResume:
    next.match = withPeriod(match, "second_half", at)
    return next
  case .matchEnd:
    next.match = withPeriod(match, "full_time", at)
    return addFeed(next, event, .fullTime, "Full time")
  case .goal(_, let team, let scorer):
    var score = match.score
    switch team {
    case .home: score.home += 1
    case .away: score.away += 1
    }
    let teamName = team == .home ? match.home.name : match.away.name
    let scorerText = scorer.map { " (\($0))" } ?? ""
    next.match?.score = score
    return addFeed(next, event, .goal, "Goal: \(teamName)\(scorerText). \(score.home)–\(score.away)")
  case .adBreakStart:
    next.adBreakActive = true
    return addFeed(next, event, .adBreakStart, "Ad break")
  case .adBreakEnd:
    next.adBreakActive = false
    return addFeed(next, event, .adBreakEnd, "Back to the match")
  case .pollOpen(_, let id):
    let phase = state.polls[id]?.phase
    if phase == .open || phase == .closed { return state }  // never reopened (R-04)
    let config = state.pollConfigs[id]
    next.polls[id] = PollRuntime(phase: .open, openedAtMs: at, closesAtMs: config?.durationMs.map { at + $0 })
    next.currentPollId = id
    return addFeed(next, event, .pollOpen, config.map { "Poll open: \($0.question)" } ?? "Poll open")
  case .pollClose(_, let id):
    let runtime = state.polls[id]
    if runtime?.phase == .closed { return state }
    next.polls[id] = PollRuntime(phase: .closed, openedAtMs: runtime?.openedAtMs, closesAtMs: at)
    let config = state.pollConfigs[id]
    return addFeed(next, event, .pollClose, config.map { "Poll closed: \($0.question)" } ?? "Poll closed")
  case .flagChange(_, let name, let enabled):
    next.flags[name] = enabled
    return next
  }
}

/// The match clock at server time [serverNowMs] (frozen when no server time is known).
public func matchClockMs(_ state: GameState, _ serverNowMs: Int?) -> Int {
  guard let match = state.match else { return 0 }
  return clockAt(match, serverNowMs ?? match.clockAtMs)
}

/// `MM:SS`, minutes not capped at 99.
public func formatMatchClock(_ ms: Int) -> String {
  let totalSeconds = ms / 1000
  return "\(twoDigits(totalSeconds / 60)):\(twoDigits(totalSeconds % 60))"
}

private let periodLabels = [
  "pre_match": "Pre-match",
  "first_half": "First half",
  "half_time": "Half time",
  "second_half": "Second half",
  "full_time": "Full time",
]

/// A readable period; a value this client does not know is shown as it is (R-08).
public func periodLabel(_ period: String) -> String { periodLabels[period] ?? period }
