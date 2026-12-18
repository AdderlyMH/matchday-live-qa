import Foundation

/// How live-sim delivers same-tick events (FORMAT.md: `a` and `b` variants).
public enum Arrival: String, Sendable {
  case asEmitted = "as_emitted"
  case reversedWithinTick = "reversed_within_tick"
}

/// vote-service's injected vote failures.
public enum FailMode: String, Sendable {
  case errorBeforeCommit = "error_before_commit"
  case dropResponseAfterCommit = "drop_response_after_commit"
}

/// An event live-sim emitted on an advance.
public struct Emitted: Sendable, Equatable {
  public let id: String
  public let seq: Int
  public let type: String

  public init(id: String, seq: Int, type: String) {
    self.id = id
    self.seq = seq
    self.type = type
  }
}

/// A vote vote-service accepted (GET /control/votes).
public struct Vote: Sendable, Equatable {
  public let voteId: String
  public let idempotencyKey: String
  public let pollId: String
  public let memberId: String
  public let optionId: String

  public init(voteId: String, idempotencyKey: String, pollId: String, memberId: String, optionId: String) {
    self.voteId = voteId
    self.idempotencyKey = idempotencyKey
    self.pollId = pollId
    self.memberId = memberId
    self.optionId = optionId
  }
}

/// A poll's public totals (GET /polls/:id).
public struct PollTotals: Sendable, Equatable {
  public let state: String
  public let counts: [String: Int]
  public let total: Int

  public init(state: String, counts: [String: Int], total: Int) {
    self.state = state
    self.counts = counts
    self.total = total
  }
}

/// The live-sim and vote-service control APIs, called directly (never
/// through the network switch, so cutting the member's network never cuts
/// the test's own control). A port of android/testkit StackClient.kt. The
/// last `callLogSize` calls are kept for the failure artifacts.
public final class StackClient: Sendable {
  public static let callLogSize = 50

  public let liveSimUrl: String
  public let voteUrl: String
  private let log = CallLog(limit: StackClient.callLogSize)
  private let http: HttpCaller

  public init(liveSimUrl: String, voteUrl: String, send: @escaping HttpSend = Http.urlSession()) {
    self.liveSimUrl = liveSimUrl
    self.voteUrl = voteUrl
    let log = self.log
    http = HttpCaller(send: send) { log.add($0) }
  }

  /// The last calls, oldest first.
  public func calls() -> [ControlCall] { log.all }

  /// Loads a live-sim scenario: a new run, rewound to just before t+0. Returns the run id.
  public func load(_ scenario: String, flags: [String: Bool] = [:]) throws -> Int {
    // flags (phase 7B): set at load, so a parity run with overlay.v2 on needs no flag_change.
    var fields: [String: Any] = ["scenario": scenario]
    if !flags.isEmpty { fields["flags"] = flags }
    let text = try http.call("POST", "\(liveSimUrl)/control/load", body: jsonBody(fields))
    return try JsonObject(text, from: "load").object("snapshot").int("run")
  }

  /// Moves live-sim's virtual clock forward by [ms] (a delta); returns what it emitted.
  @discardableResult
  public func advance(ms: Int, arrival: Arrival = .asEmitted) throws -> [Emitted] {
    let body = jsonBody(["ms": ms, "arrival": arrival.rawValue])
    let text = try http.call("POST", "\(liveSimUrl)/control/advance", body: body)
    return try JsonObject(text, from: "advance").objects("emitted").map {
      Emitted(id: try $0.string("id"), seq: try $0.int("seq"), type: try $0.string("type"))
    }
  }

  /// Waits (server side, bounded by [timeoutMs]) until vote-service has applied [seq] of run [minRun] or later.
  /// Returns the applied seq.
  @discardableResult
  public func waitForSeq(_ seq: Int, minRun: Int, timeoutMs: Int = 10_000) throws -> Int {
    let body = jsonBody(["seq": seq, "min_run": minRun, "timeout_ms": timeoutMs])
    let text = try http.call("POST", "\(voteUrl)/control/wait-for-seq", body: body)
    return try JsonObject(text, from: "wait-for-seq").int("applied_seq")
  }

  /// live-sim drops every /live socket at once (close 1006).
  public func injectDisconnect() throws {
    try http.call("POST", "\(liveSimUrl)/control/inject/disconnect")
  }

  /// live-sim re-delivers an emitted event, same id and seq.
  public func injectDuplicate(_ eventId: String) throws {
    try http.call("POST", "\(liveSimUrl)/control/inject/duplicate", body: jsonBody(["event_id": eventId]))
  }

  /// Changes a flag: live-sim emits a flag_change at the current virtual time.
  public func setFlag(_ name: String, enabled: Bool) throws {
    try http.call("PUT", "\(liveSimUrl)/control/flags/\(name)", body: jsonBody(["enabled": enabled]))
  }

  /// vote-service fails the next [count] votes in [mode].
  public func failNext(_ count: Int, mode: FailMode) throws {
    try http.call("POST", "\(voteUrl)/control/fail-next", body: jsonBody(["count": count, "mode": mode.rawValue]))
  }

  /// Every vote vote-service accepted.
  public func votes() throws -> [Vote] {
    let text = try http.call("GET", "\(voteUrl)/control/votes")
    return try JsonObject(text, from: "votes").objects("votes").map {
      Vote(
        voteId: try $0.string("vote_id"),
        idempotencyKey: try $0.string("idempotency_key"),
        pollId: try $0.string("poll_id"),
        memberId: try $0.string("member_id"),
        optionId: try $0.string("option_id")
      )
    }
  }

  /// The votes of one member.
  public func votes(from member: String) throws -> [Vote] { try votes().filter { $0.memberId == member } }

  /// The poll's tally version at vote-service (the parity trace waits until the app has it).
  public func tallyVersion(_ id: String) throws -> Int {
    try JsonObject(try http.call("GET", "\(voteUrl)/polls/\(id)"), from: "poll \(id)").int("version")
  }

  public func poll(_ id: String) throws -> PollTotals {
    let poll = try JsonObject(try http.call("GET", "\(voteUrl)/polls/\(id)"), from: "poll \(id)")
    let counts = try poll.object("counts")
    var byOption: [String: Int] = [:]
    for key in counts.fields.keys { byOption[key] = try counts.int(key) }
    return PollTotals(state: try poll.string("state"), counts: byOption, total: try poll.int("total"))
  }
}

/// The last [limit] calls, thread-safe.
final class CallLog: @unchecked Sendable {
  private let lock = NSLock()
  private var entries: [ControlCall] = []
  private let limit: Int

  init(limit: Int) { self.limit = limit }

  func add(_ call: ControlCall) {
    lock.withLock {
      entries.append(call)
      if entries.count > limit { entries.removeFirst(entries.count - limit) }
    }
  }

  var all: [ControlCall] { lock.withLock { entries } }
}
