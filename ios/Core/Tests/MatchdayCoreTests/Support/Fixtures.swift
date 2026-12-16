@testable import MatchdayCore

// Invented teams only (CLAUDE.md rule 1).
let homeName = "Lumen Bay Lanterns"
let awayName = "Ironvale Foxes"

let poll1 = PollConfigWire(
  id: "poll-1",
  question: "Who will score next?",
  options: [
    PollOption(id: "option-a", label: "Lumen Bay Lanterns"),
    PollOption(id: "option-b", label: "Ironvale Foxes"),
    PollOption(id: "option-c", label: "No more goals"),
  ],
  durationMs: 30000
)

func eventId(_ seq: Int) -> String {
  let digits = String(seq)
  return "evt-" + String(repeating: "0", count: max(0, 4 - digits.count)) + digits
}

/// An event envelope as live-sim sends it.
func event(_ seq: Int, _ type: String, _ payload: [String: JSONValue] = [:], at: Int = 0) -> LiveEvent {
  LiveEvent(id: eventId(seq), seq: seq, at: at, type: type, payload: payload)
}

let adBreakEnd = event(1, "ad_break_end")
let pollOpen = event(2, "poll_open", ["poll_id": "poll-1"])
let pollClose = event(3, "poll_close", ["poll_id": "poll-1"], at: 30000)

func goal(_ seq: Int, _ team: String, _ scorer: String? = nil, at: Int = 0) -> LiveEvent {
  var payload: [String: JSONValue] = ["team": .string(team)]
  if let scorer { payload["scorer"] = .string(scorer) }
  return event(seq, "goal", payload, at: at)
}

func flagOff(_ seq: Int) -> LiveEvent {
  event(seq, "flag_change", ["name": "polls.enabled", "enabled": false])
}

func optionsJson(_ options: [PollOption]) -> JSONValue {
  .array(options.map { .object(["id": .string($0.id), "label": .string($0.label)]) })
}

private func orNull(_ value: String?) -> JSONValue { value.map(JSONValue.string) ?? .null }
private func orNull(_ value: Int?) -> JSONValue { value.map(JSONValue.int) ?? .null }

func pollJson(
  id: String? = "poll-1",
  question: String? = poll1.question,
  state: String = "open",
  openedAtMs: Int? = nil,
  closesAtMs: Int? = nil,
  options: [PollOption] = poll1.options
) -> JSONValue {
  .object([
    "id": orNull(id),
    "question": orNull(question),
    "options": optionsJson(options),
    "state": .string(state),
    "opened_at_ms": orNull(openedAtMs),
    "closes_at_ms": orNull(closesAtMs),
  ])
}

let noPoll = pollJson(id: nil, question: nil, state: "none", options: [])

/// The VOTE-003 moment just before t+0: half time, 1-0, an ad break playing
/// since t-30000ms, no poll yet. Override any part.
func snapshotJson(
  run: Int = 1,
  virtualMs: Int = 0,
  lastSeq: Int = 0,
  period: String = "half_time",
  matchClockMs: Int = 2_700_000,
  home: Int = 1,
  away: Int = 0,
  adActive: Bool = true,
  poll: JSONValue = noPoll,
  flags: [String: JSONValue] = ["polls.enabled": true]
) -> JSONValue {
  .object([
    "run": .int(run),
    "virtual_ms": .int(virtualMs),
    "last_seq": .int(lastSeq),
    "match": .object([
      "home": .object(["id": "lumen-bay", "name": .string(homeName), "short_name": "LBL"]),
      "away": .object(["id": "ironvale", "name": .string(awayName), "short_name": "IVF"]),
      "score": .object(["home": .int(home), "away": .int(away)]),
      "period": .string(period),
      "match_clock_ms": .int(matchClockMs),
    ]),
    "ad_break": .object(["active": .bool(adActive), "started_at_ms": adActive ? -30000 : .null]),
    "poll": poll,
    "flags": .object(flags),
  ])
}

/// The parsed form of `snapshotJson`.
func snapshot(_ json: JSONValue = snapshotJson()) -> Snapshot {
  guard case .snapshot(let parsed, _)? = parseLiveMessage(Msg.snapshot(json)) else {
    fatalError("fixture does not parse: \(json.jsonText)")
  }
  return parsed
}

enum Msg {
  static func snapshot(_ snapshot: JSONValue = snapshotJson(), reset: Bool = false) -> String {
    var fields: [String: JSONValue] = ["type": "snapshot", "snapshot": snapshot]
    if reset { fields["reset"] = true }
    return JSONValue.object(fields).jsonText
  }

  static func resumed(_ fromSeq: Int, run: Int = 1) -> String {
    #"{"type":"resumed","from_seq":\#(fromSeq),"run":\#(run)}"#
  }

  static func event(_ e: LiveEvent) -> String {
    JSONValue.object([
      "type": "event",
      "event": .object([
        "id": .string(e.id),
        "seq": .int(e.seq),
        "at": .int(e.at),
        "type": .string(e.type),
        "payload": .object(e.payload),
      ]),
    ]).jsonText
  }
}

enum VoteMsg {
  static func tallyJson(
    pollId: String = "poll-1",
    state: String = "open",
    counts: [String: Int] = ["option-a": 1],
    total: Int? = nil,
    version: Int = 1
  ) -> JSONValue {
    .object([
      "poll_id": .string(pollId),
      "state": .string(state),
      "counts": .object(counts.mapValues(JSONValue.int)),
      "total": .int(total ?? counts.values.reduce(0, +)),
      "version": .int(version),
    ])
  }

  static func tallySnapshot(_ polls: JSONValue...) -> String {
    JSONValue.object(["type": "tally_snapshot", "polls": .array(polls)]).jsonText
  }

  static func pollState(_ pollId: String, _ state: String, _ version: Int = 0) -> String {
    #"{"type":"poll_state","poll_id":"\#(pollId)","state":"\#(state)","version":\#(version)}"#
  }

  static func tally(_ pollId: String, _ counts: [String: Int], _ version: Int, final: Bool = false) -> String {
    var fields: [String: JSONValue] = [
      "type": "tally",
      "poll_id": .string(pollId),
      "counts": .object(counts.mapValues(JSONValue.int)),
      "total": .int(counts.values.reduce(0, +)),
      "version": .int(version),
    ]
    if final { fields["final"] = true }
    return JSONValue.object(fields).jsonText
  }
}

func pollsJson(_ polls: PollConfigWire...) -> String {
  let list = polls.map { p -> JSONValue in
    .object([
      "id": .string(p.id),
      "question": .string(p.question),
      "options": optionsJson(p.options),
      "duration_ms": .int(p.durationMs),
    ])
  }
  return JSONValue.object(["polls": .array(list)]).jsonText
}

func accepted(_ optionId: String, pollId: String = "poll-1", memberId: String = "member-a") -> String {
  #"{"vote_id":"vote-1","poll_id":"\#(pollId)","member_id":"\#(memberId)","option_id":"\#(optionId)","accepted_at_seq":2}"#
}
