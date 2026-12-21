/// Follows live-sim's `/live` feed, by the rules in live-sim/README.md (a port
/// of android/core LiveClient.kt, itself a port of tv-web's live-client).
///
/// - First connection, or after close code 4001 (a new run): no `since`. The
///   snapshot replaces state and resets the applied seq.
/// - After any other drop: `since=<applied seq>&run=<run>`. `resumed` keeps
///   state; a snapshot with `reset: true` drops it.
/// - Events with seq <= applied are dropped (duplicates, R-04). Events ahead of
///   applied+1 wait in a buffer until the gap is filled, then go out in seq
///   order (out-of-order arrival, R-01/R-04). A gap open for `gapTimeoutMs`
///   forces a reconnect with `since`, and the replay fills it.
/// - Everything accepted before the next frame goes out as ONE batch, so the UI
///   renders once: ad_break_end and poll_open of the same tick paint together
///   when both arrive before the frame. They are two messages: when a frame
///   comes between them, the poll paints one frame later, which R-01 allows
///   ("within one frame of ad-overlay being hidden"); never with the ad.
/// - Reconnects back off from 250 ms to 5 s.
///
/// Not thread-safe: every call and callback runs on the scheduler's thread.
public final class LiveClient {
  /// Runs before every connection without `since` (first one, new run), for
  /// example to fetch the poll configuration. It calls `done(true)` on success;
  /// `done(false)` counts as a failed attempt and is retried with backoff.
  public typealias Prepare = (_ done: @escaping (Bool) -> Void) -> Void

  public static let gapTimeoutMs = 2000
  /// live-sim closes every socket with this code when a scenario is loaded or reset.
  public static let closeNewRun = 4001

  private let url: String
  private let transport: any LiveTransport
  private let scheduler: any Scheduler
  private let onBatch: (LiveBatch) -> Void
  private let onStatus: (ConnectionStatus) -> Void
  private let prepare: Prepare?

  private var socket: (any ClientSocket)?
  /// Identifies the current socket; callbacks from an older one are ignored.
  private var connection = 0
  /// Identifies the running prepare; a late answer from an older one is ignored.
  private var prepareToken = 0
  private var stopped = true
  private var status: ConnectionStatus?
  private var runId: Int?

  /// Highest seq accepted into a batch (applied, or about to be at the next frame).
  private var accepted = 0
  /// No message yet on the current socket.
  private var awaitingFirst = true
  /// Next connection goes without since.
  private var fresh = true
  private var failures = 0
  /// A snapshot arrived on the open socket: report "connected" with its batch.
  private var connectOnFlush = false
  private var buffer: [Int: LiveEvent] = [:]
  private var pendingSnapshot: SnapshotUpdate?
  private var pendingEvents: [LiveEvent] = []
  private var cancelFrame: Cancel?
  private var cancelGap: Cancel?
  private var cancelReconnect: Cancel?

  public var appliedSeq: Int { accepted }
  public var run: Int? { runId }

  public init(
    url: String,
    transport: any LiveTransport,
    scheduler: any Scheduler,
    onBatch: @escaping (LiveBatch) -> Void,
    onStatus: @escaping (ConnectionStatus) -> Void,
    prepare: Prepare? = nil
  ) {
    self.url = url
    self.transport = transport
    self.scheduler = scheduler
    self.onBatch = onBatch
    self.onStatus = onStatus
    self.prepare = prepare
  }

  public func start() {
    if !stopped { return }
    stopped = false
    setStatus(.connecting)
    connect()
  }

  public func stop() {
    stopped = true
    cancelFrame?.cancel()
    cancelGap?.cancel()
    cancelReconnect?.cancel()
    cancelFrame = nil
    cancelGap = nil
    cancelReconnect = nil
    prepareToken += 1
    detach()?.close()
  }

  private func setStatus(_ next: ConnectionStatus) {
    if stopped || status == next { return }
    status = next
    onStatus(next)
  }

  private func connect() {
    cancelReconnect = nil
    if stopped { return }
    let resume = !fresh && runId != nil
    guard !resume, let prepare else {
      open(resume: resume)
      return
    }
    prepareToken += 1
    let token = prepareToken
    prepare { [weak self] ok in
      guard let self, self.prepareToken == token, !self.stopped else { return }
      self.prepareToken += 1
      if ok { self.open(resume: false) } else { self.failed() }
    }
  }

  private func open(resume: Bool) {
    if stopped { return }
    var target = url
    if resume, let runId { target = "\(url)?since=\(accepted)&run=\(runId)" }
    connection += 1
    let token = connection
    awaitingFirst = true
    buffer.removeAll()
    socket = transport.open(
      url: target,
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

  /// Forgets the current socket so its close is not treated as a drop.
  private func detach() -> (any ClientSocket)? {
    let current = socket
    socket = nil
    connection += 1
    return current
  }

  private func receive(_ text: String) {
    guard let message = parseLiveMessage(text) else { return }  // unknown or broken: ignored (R-08)
    switch message {
    case .snapshot(let snapshot, let reset):
      pendingSnapshot = SnapshotUpdate(snapshot: snapshot, reset: reset)
      pendingEvents.removeAll()
      accepted = snapshot.lastSeq
      runId = snapshot.run
      buffer.removeAll()
      clearGap()
      firstMessage()
      connectOnFlush = true
      requestFrame()
    case .resumed(_, let run):
      if run != runId {
        // Not our run: never resume into it. Start again from a snapshot.
        fresh = true
        detach()?.close()
        cancelReconnect = scheduler.schedule(afterMs: 0) { [weak self] in self?.connect() }
        return
      }
      firstMessage()
      setStatus(.connected)  // state is kept and already on screen
    case .event(let event):
      if awaitingFirst { return }
      accept(event)
    }
  }

  private func firstMessage() {
    awaitingFirst = false
    fresh = false
    failures = 0
  }

  private func accept(_ event: LiveEvent) {
    if event.seq <= accepted || buffer[event.seq] != nil { return }  // duplicate (R-04)
    buffer[event.seq] = event
    var drained = false
    while let next = buffer.removeValue(forKey: accepted + 1) {
      pendingEvents.append(next)
      accepted = next.seq
      drained = true
    }
    if drained { requestFrame() }
    if buffer.isEmpty {
      clearGap()
    } else if cancelGap == nil {
      cancelGap = scheduler.schedule(afterMs: Self.gapTimeoutMs) { [weak self] in self?.gapTimedOut() }
    }
  }

  private func clearGap() {
    cancelGap?.cancel()
    cancelGap = nil
  }

  private func gapTimedOut() {
    cancelGap = nil
    buffer.removeAll()
    detach()?.close()
    connect()  // with since: the replay fills the gap
  }

  private func requestFrame() {
    if cancelFrame == nil { cancelFrame = scheduler.frame { [weak self] in self?.flush() } }
  }

  private func flush() {
    cancelFrame = nil
    let snapshot = pendingSnapshot
    let events = pendingEvents
    pendingSnapshot = nil
    pendingEvents.removeAll()
    let connected = connectOnFlush
    connectOnFlush = false
    if let snapshot {
      onBatch(LiveBatch(snapshot: snapshot, events: events, connected: connected))
      if connected { setStatus(.connected) }
    } else if !events.isEmpty {
      onBatch(LiveBatch(snapshot: nil, events: events))
    }
  }

  private func closed(_ code: Int) {
    socket = nil
    connection += 1
    connectOnFlush = false
    clearGap()
    buffer.removeAll()
    if stopped { return }
    if code == Self.closeNewRun {
      fresh = true
      failures = 0
      setStatus(.reconnecting)
      cancelReconnect = scheduler.schedule(afterMs: 0) { [weak self] in self?.connect() }
      return
    }
    failed()
  }

  private func failed() {
    if stopped { return }
    if status == .connected { setStatus(.reconnecting) }
    let delay = backoffDelay(failures)
    failures += 1
    cancelReconnect = scheduler.schedule(afterMs: delay) { [weak self] in self?.connect() }
  }
}

public struct SnapshotUpdate: Sendable, Equatable {
  public var snapshot: Snapshot
  public var reset: Bool
}

public struct LiveBatch: Sendable, Equatable {
  /// Applied first, when present: it replaces the client state.
  public var snapshot: SnapshotUpdate?
  /// Then these, in seq order, with no gaps and no duplicates.
  public var events: [LiveEvent]
  /// Only on a batch with a snapshot: true if the socket that sent it is still
  /// open. The client counts as connected from this batch on, so the
  /// connection banner goes in the same state change that paints the snapshot.
  public var connected: Bool?

  init(snapshot: SnapshotUpdate?, events: [LiveEvent], connected: Bool? = nil) {
    self.snapshot = snapshot
    self.events = events
    self.connected = connected
  }
}
