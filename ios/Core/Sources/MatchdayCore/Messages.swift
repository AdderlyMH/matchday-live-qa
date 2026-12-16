// Everything the client receives: live-sim WebSocket messages and HTTP
// responses, vote-service WebSocket messages and vote responses (a port of
// android/core Messages.kt).
//
// Parsing is loose on purpose (risk R-08): unknown fields are dropped, unknown
// message types and event types are ignored, and nothing here ever throws. A
// message that cannot be read is nil, and the caller skips it.

// MARK: shared

public struct PollOption: Sendable, Equatable {
  public var id: String
  public var label: String
}

public struct Team: Sendable, Equatable {
  public var id: String
  public var name: String
  public var shortName: String
}

// MARK: live-sim WebSocket

/// An event envelope. `type` is any string: unknown types still carry a seq the client must count.
public struct LiveEvent: Sendable, Equatable {
  public var id: String
  public var seq: Int
  public var at: Int
  public var type: String
  public var payload: [String: JSONValue] = [:]
}

public struct Score: Sendable, Equatable {
  public var home: Int
  public var away: Int
}

public struct SnapshotMatch: Sendable, Equatable {
  public var home: Team
  public var away: Team
  public var score: Score
  /// Known: pre_match, first_half, half_time, second_half, full_time. New values are shown as they are.
  public var period: String
  public var matchClockMs: Int
}

public struct SnapshotAdBreak: Sendable, Equatable {
  public var active: Bool
  public var startedAtMs: Int?
}

public struct SnapshotPoll: Sendable, Equatable {
  public var id: String?
  public var question: String?
  public var options: [PollOption]
  /// Known: none, open, closed.
  public var state: String
  public var openedAtMs: Int?
  public var closesAtMs: Int?
}

public struct Snapshot: Sendable, Equatable {
  public var run: Int
  public var virtualMs: Int
  public var lastSeq: Int
  public var match: SnapshotMatch
  public var adBreak: SnapshotAdBreak
  public var poll: SnapshotPoll
  /// Only boolean flags: a flag with a new value type does not break the snapshot.
  public var flags: [String: Bool] = [:]
}

public enum LiveMessage: Sendable, Equatable {
  case snapshot(Snapshot, reset: Bool)
  case resumed(fromSeq: Int, run: Int)
  case event(LiveEvent)
}

private func typeField(_ value: JSONValue) -> String? {
  guard case .object(let fields) = value, case .string(let type)? = fields["type"] else { return nil }
  return type
}

private func decodeOption(_ value: JSONValue) throws -> PollOption {
  let f = try Fields(value)
  return PollOption(id: try f.string("id"), label: try f.string("label"))
}

private func decodeTeam(_ f: Fields) throws -> Team {
  Team(id: try f.string("id"), name: try f.string("name"), shortName: try f.string("short_name"))
}

func decodeEvent(_ value: JSONValue?) throws -> LiveEvent {
  let f = try Fields(value)
  return LiveEvent(
    id: try f.string("id"),
    seq: try f.int("seq"),
    at: try f.int("at"),
    type: try f.string("type"),
    payload: try f.objectOrEmpty("payload")
  )
}

private func decodeSnapshot(_ f: Fields) throws -> Snapshot? {
  let m = try f.object("match")
  let score = try m.object("score")
  let match = SnapshotMatch(
    home: try decodeTeam(try m.object("home")),
    away: try decodeTeam(try m.object("away")),
    score: Score(home: try score.int("home"), away: try score.int("away")),
    period: try m.string("period"),
    matchClockMs: try m.int("match_clock_ms")
  )
  let ad = try f.object("ad_break")
  let p = try f.object("poll")
  let poll = SnapshotPoll(
    id: try p.optionalString("id"),
    question: try p.optionalString("question"),
    options: try p.array("options").map(decodeOption),
    state: try p.string("state"),
    openedAtMs: try p.optionalInt("opened_at_ms"),
    closesAtMs: try p.optionalInt("closes_at_ms")
  )
  let run = try f.int("run")
  let lastSeq = try f.int("last_seq")
  guard run >= 1, lastSeq >= 0, match.score.home >= 0, match.score.away >= 0 else { return nil }
  var flags: [String: Bool] = [:]
  for (name, value) in try f.objectOrEmpty("flags") {
    if case .bool(let enabled) = value { flags[name] = enabled }
  }
  return Snapshot(
    run: run,
    virtualMs: try f.int("virtual_ms"),
    lastSeq: lastSeq,
    match: match,
    adBreak: SnapshotAdBreak(active: try ad.bool("active"), startedAtMs: try ad.optionalInt("started_at_ms")),
    poll: poll,
    flags: flags
  )
}

/// Parses one live-sim message (JSON text). Unknown or broken messages are nil.
public func parseLiveMessage(_ text: String) -> LiveMessage? {
  guard let element = parseJSON(text), let f = try? Fields(element) else { return nil }
  switch typeField(element) {
  case "snapshot":
    guard let snapshot = try? decodeSnapshot(try f.object("snapshot")),
      let reset = try? f.bool("reset", default: false)
    else { return nil }
    return .snapshot(snapshot, reset: reset)
  case "resumed":
    guard let fromSeq = try? f.int("from_seq"), let run = try? f.int("run"), fromSeq >= 0, run >= 1 else {
      return nil
    }
    return .resumed(fromSeq: fromSeq, run: run)
  case "event":
    guard let event = try? decodeEvent(f.values["event"]), event.seq >= 1 else { return nil }
    return .event(event)
  default:
    return nil
  }
}

// MARK: known event types

public enum Side: Sendable, Equatable {
  case home, away
}

/// An event of a type the client applies, with its payload typed.
public enum KnownEvent: Sendable, Equatable {
  case matchStart(LiveEvent)
  case halfTime(LiveEvent)
  case matchResume(LiveEvent)
  case matchEnd(LiveEvent)
  case adBreakStart(LiveEvent)
  case adBreakEnd(LiveEvent)
  case goal(LiveEvent, team: Side, scorer: String?)
  case pollOpen(LiveEvent, pollId: String)
  case pollClose(LiveEvent, pollId: String)
  case flagChange(LiveEvent, name: String, enabled: Bool)

  public var event: LiveEvent {
    switch self {
    case .matchStart(let e), .halfTime(let e), .matchResume(let e), .matchEnd(let e), .adBreakStart(let e),
      .adBreakEnd(let e), .goal(let e, _, _), .pollOpen(let e, _), .pollClose(let e, _), .flagChange(let e, _, _):
      e
    }
  }
}

private func payloadString(_ payload: [String: JSONValue], _ key: String) -> String? {
  guard case .string(let value)? = payload[key] else { return nil }
  return value
}

/// Types an event the client knows how to apply; nil for unknown types or bad payloads (R-08).
public func toKnownEvent(_ event: LiveEvent) -> KnownEvent? {
  let p = event.payload
  switch event.type {
  case "match_start": return .matchStart(event)
  case "half_time": return .halfTime(event)
  case "match_resume": return .matchResume(event)
  case "match_end": return .matchEnd(event)
  case "ad_break_start": return .adBreakStart(event)
  case "ad_break_end": return .adBreakEnd(event)
  case "goal":
    let team: Side
    switch payloadString(p, "team") {
    case "home": team = .home
    case "away": team = .away
    default: return nil
    }
    // A scorer that is present must be a string (null included, as in kotlinx).
    if p["scorer"] != nil && payloadString(p, "scorer") == nil { return nil }
    return .goal(event, team: team, scorer: payloadString(p, "scorer"))
  case "poll_open":
    return payloadString(p, "poll_id").map { .pollOpen(event, pollId: $0) }
  case "poll_close":
    return payloadString(p, "poll_id").map { .pollClose(event, pollId: $0) }
  case "flag_change":
    guard let name = payloadString(p, "name"), case .bool(let enabled)? = p["enabled"] else { return nil }
    return .flagChange(event, name: name, enabled: enabled)
  default:
    return nil
  }
}

// MARK: live-sim HTTP

public struct PollConfigWire: Sendable, Equatable {
  public var id: String
  public var question: String
  public var options: [PollOption]
  public var durationMs: Int
}

/// `GET /polls`. A poll that does not parse is left out; a body that is not a list is nil.
public func parsePollsResponse(_ text: String?) -> [PollConfigWire]? {
  guard let text, let f = try? Fields(parseJSON(text)), let list = try? f.array("polls") else { return nil }
  return list.compactMap { item in
    guard let p = try? Fields(item),
      let poll = try? PollConfigWire(
        id: p.string("id"),
        question: p.string("question"),
        options: p.array("options").map(decodeOption),
        durationMs: p.int("duration_ms")
      ),
      !poll.options.isEmpty, poll.durationMs > 0
    else { return nil }
    return poll
  }
}

public struct TimeResponse: Sendable, Equatable {
  public var virtualMs: Int
  public var running: Bool
  public var mode: String
}

/// `GET /time`.
public func parseTimeResponse(_ text: String?) -> TimeResponse? {
  guard let text, let f = try? Fields(parseJSON(text)) else { return nil }
  return try? TimeResponse(virtualMs: f.int("virtual_ms"), running: f.bool("running"), mode: f.string("mode"))
}

// MARK: vote-service

public struct PollTallyWire: Sendable, Equatable {
  public var pollId: String
  public var state: String
  public var counts: [String: Int]
  public var total: Int
  public var version: Int

  var isValid: Bool { total >= 0 && version >= 0 && counts.values.allSatisfy { $0 >= 0 } }
}

public enum VoteMessage: Sendable, Equatable {
  case tallySnapshot([PollTallyWire])
  case pollState(pollId: String, state: String, version: Int)
  case tally(pollId: String, counts: [String: Int], total: Int, version: Int, final: Bool?)
}

private func decodeTally(_ value: JSONValue) throws -> PollTallyWire {
  let f = try Fields(value)
  return PollTallyWire(
    pollId: try f.string("poll_id"),
    state: try f.string("state"),
    counts: try f.intMap("counts"),
    total: try f.int("total"),
    version: try f.int("version")
  )
}

/// Parses one vote-service message (JSON text). Unknown or broken messages are nil.
public func parseVoteMessage(_ text: String) -> VoteMessage? {
  guard let element = parseJSON(text), let f = try? Fields(element) else { return nil }
  switch typeField(element) {
  case "tally_snapshot":
    guard let polls = try? f.array("polls").map(decodeTally), polls.allSatisfy(\.isValid) else { return nil }
    return .tallySnapshot(polls)
  case "poll_state":
    guard let pollId = try? f.string("poll_id"), let state = try? f.string("state"),
      let version = try? f.int("version"), version >= 0
    else { return nil }
    return .pollState(pollId: pollId, state: state, version: version)
  case "tally":
    // Not `try?` on each field: it flattens an optional, so a missing `final` would read as unreadable.
    let message = try? VoteMessage.tally(
      pollId: f.string("poll_id"),
      counts: f.intMap("counts"),
      total: f.int("total"),
      version: f.int("version"),
      final: f.optionalBool("final")
    )
    guard case .tally(_, let counts, let total, let version, _)? = message,
      total >= 0, version >= 0, counts.values.allSatisfy({ $0 >= 0 })
    else { return nil }
    return message
  default:
    return nil
  }
}

public struct VoteAccepted: Sendable, Equatable {
  public var voteId: String
  public var pollId: String
  public var memberId: String
  public var optionId: String
  public var acceptedAtSeq: Int
}

/// 201 and the 200 idempotent replay of `POST /polls/:id/votes`.
public func parseVoteAccepted(_ text: String?) -> VoteAccepted? {
  guard let text, let f = try? Fields(parseJSON(text)),
    let accepted = try? VoteAccepted(
      voteId: f.string("vote_id"),
      pollId: f.string("poll_id"),
      memberId: f.string("member_id"),
      optionId: f.string("option_id"),
      acceptedAtSeq: f.int("accepted_at_seq")
    ),
    accepted.acceptedAtSeq >= 0
  else { return nil }
  return accepted
}

public struct ErrorBody: Sendable, Equatable {
  public var error: String
  public var optionId: String?
}

/// Every vote-service error: `{ error, option_id? }`.
public func parseErrorBody(_ text: String?) -> ErrorBody? {
  guard let text, let f = try? Fields(parseJSON(text)) else { return nil }
  return try? ErrorBody(error: f.string("error"), optionId: f.optionalString("option_id"))
}
