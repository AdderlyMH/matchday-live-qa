// Follows vote-service's `/live` tally push (vote-service/README.md; a port of
// android/core VoteClient.kt): the first message is a `tally_snapshot`, then
// `poll_state` and `tally`. A tally with a lower version than the one held is
// dropped (R-04). Close code 4001 is a new run: reconnect at once, the new
// tally_snapshot replaces everything. Other drops reconnect with backoff.

public struct PollTally: Sendable, Equatable {
  public var pollId: String
  /// vote-service's view of the poll: not_open, open, closed (or a value this client does not know).
  public var state: String?
  public var counts: [String: Int]
  public var total: Int
  public var version: Int
}

public typealias TallyState = [String: PollTally]

private let stateRank = ["not_open": 0, "open": 1, "closed": 2]

/// Pure: the tallies after one message.
public func reduceTallies(_ state: TallyState, _ message: VoteMessage) -> TallyState {
  reduceTalliesIfChanged(state, message) ?? state
}

/// The tallies after one message, or nil when the message is dropped. Kotlin
/// returns the same instance and callers compare identity; value types have
/// no identity, so "dropped" is said explicitly.
func reduceTalliesIfChanged(_ state: TallyState, _ message: VoteMessage) -> TallyState? {
  switch message {
  case .tallySnapshot(let polls):
    var next: TallyState = [:]
    for p in polls {
      next[p.pollId] = PollTally(pollId: p.pollId, state: p.state, counts: p.counts, total: p.total, version: p.version)
    }
    return next
  case .pollState(let pollId, let pollState, let version):
    let held = state[pollId]
    let heldRank = held?.state.flatMap { stateRank[$0] } ?? -1
    let newRank = stateRank[pollState] ?? heldRank
    if held != nil && newRank < heldRank { return nil }  // moves forward only
    var next = state
    next[pollId] = PollTally(
      pollId: pollId,
      state: pollState,
      counts: held?.counts ?? [:],
      total: held?.total ?? 0,
      version: max(held?.version ?? 0, version)
    )
    return next
  case .tally(let pollId, let counts, let total, let version, _):
    let held = state[pollId]
    if let held, version < held.version { return nil }  // stale (R-04)
    var next = state
    next[pollId] = PollTally(pollId: pollId, state: held?.state, counts: counts, total: total, version: version)
    return next
  }
}

/// Not thread-safe: every call and callback runs on the scheduler's thread.
public final class VoteClient {
  private let url: String
  private let transport: any LiveTransport
  private let scheduler: any Scheduler
  private let onTallies: (TallyState) -> Void
  private let onStatus: (ConnectionStatus) -> Void

  private var socket: (any ClientSocket)?
  /// Identifies the current socket; callbacks from an older one are ignored.
  private var connection = 0
  private var stopped = true
  private var status: ConnectionStatus?
  private var tallies: TallyState = [:]
  private var failures = 0
  private var cancelReconnect: Cancel?

  public init(
    url: String,
    transport: any LiveTransport,
    scheduler: any Scheduler,
    onTallies: @escaping (TallyState) -> Void,
    onStatus: @escaping (ConnectionStatus) -> Void
  ) {
    self.url = url
    self.transport = transport
    self.scheduler = scheduler
    self.onTallies = onTallies
    self.onStatus = onStatus
  }

  public func start() {
    if !stopped { return }
    stopped = false
    setStatus(.connecting)
    connect()
  }

  public func stop() {
    stopped = true
    cancelReconnect?.cancel()
    cancelReconnect = nil
    let current = socket
    socket = nil
    connection += 1
    current?.close()
  }

  private func setStatus(_ next: ConnectionStatus) {
    if stopped || status == next { return }
    status = next
    onStatus(next)
  }

  private func connect() {
    cancelReconnect = nil
    if stopped { return }
    connection += 1
    let token = connection
    socket = transport.open(
      url: url,
      listener: SocketListener(
        onMessage: { [weak self] text in
          guard let self, self.connection == token else { return }
          self.receive(text)
        },
        onClosed: { [weak self] code in
          guard let self, self.connection == token else { return }
          self.closed(code)
        }
      )
    )
  }

  private func receive(_ text: String) {
    guard let message = parseVoteMessage(text) else { return }  // unknown or broken: ignored (R-08)
    if case .tallySnapshot = message {
      failures = 0
      setStatus(.connected)
    }
    guard let next = reduceTalliesIfChanged(tallies, message) else { return }
    tallies = next
    onTallies(next)
  }

  private func closed(_ code: Int) {
    socket = nil
    connection += 1
    if stopped { return }
    if status == .connected { setStatus(.reconnecting) }
    if code == LiveClient.closeNewRun {
      failures = 0
      cancelReconnect = scheduler.schedule(afterMs: 0) { [weak self] in self?.connect() }
      return
    }
    let delay = backoffDelay(failures)
    failures += 1
    cancelReconnect = scheduler.schedule(afterMs: delay) { [weak self] in self?.connect() }
  }
}
