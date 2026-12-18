import MatchdayTestKit
import XCTest

@testable import MatchdayCore

// iOS's contract with live-sim (contracts/pacts/ios-live-sim.json, ADR 0013
// phase 5B). Every message MatchdayCore handles from GET /live (the snapshot,
// the snapshot with reset, resumed, and each of the ten event types it
// applies) and the two HTTP calls it makes (GET /polls, GET /time) go through
// its real decoders, reducer, live client, MatchApi and store, and each case
// asserts what the client does. live-sim's provider test replays every
// interaction from its real engine with Pact's verifier.
//
// Descriptions and provider states are tv-web's (contracts/provider-states.yaml):
// the same message means the same in every pact. Bodies hold only what
// Messages.swift reads: type matchers for values the client shows or counts,
// exact values for what it switches on.

private let statePollOpen = PactProviderState("the half-time poll of full-match-demo is open")
private let stateNewRun = PactProviderState("full-match-demo has a new run and the client was on the previous one")
private let stateResume = PactProviderState("full-match-demo has emitted events up to the first goal")
private let stateLoaded = PactProviderState("full-match-demo is loaded")
private func stateEvent(_ type: String) -> PactProviderState {
  PactProviderState("full-match-demo emits an event", params: ["type": .string(type)])
}

private let pollId = "poll-half-time"
private let question = "Who had the better first half?"
private let halfTimePoll = PollConfigWire(
  id: pollId,
  question: question,
  options: [
    PollOption(id: "option-a", label: "Lumen Bay Lanterns"),
    PollOption(id: "option-b", label: "Ironvale Foxes"),
    PollOption(id: "option-c", label: "Even"),
  ],
  durationMs: 30000
)

private func team(_ id: String, _ name: String, _ short: String) -> PactBody {
  ["id": .string(id), "name": .string(name), "short_name": .string(short)]
}

/// The snapshot fields iOS reads (decodeSnapshot in Messages.swift). Not ad_break.started_at_ms.
private func snapshotBody(
  run: Int,
  virtualMs: Int,
  lastSeq: Int,
  score: (Int, Int),
  period: String,
  clock: Int,
  poll: PactBody
) -> PactBody {
  [
    "run": .integer(run),
    "virtual_ms": .integer(virtualMs),
    "last_seq": .integer(lastSeq),
    "match": [
      "home": team("lumen-bay", "Lumen Bay Lanterns", "LBL"),
      "away": team("ironvale", "Ironvale Foxes", "IVF"),
      "score": ["home": .integer(score.0), "away": .integer(score.1)],
      "period": .string(period),  // shown as it is when unknown: the type is enough
      "match_clock_ms": .integer(clock),
    ],
    "ad_break": ["active": .boolean(false)],
    "poll": poll,
    // The kill switch: iOS hides voting when polls.enabled is false.
    "flags": ["polls.enabled": .boolean(true)],
  ]
}

/// iOS state before an event: the full-match-demo teams, 1-0 unless overridden, in [period], poll configs known.
private func stateBefore(_ period: String, home: Int = 1, adActive: Bool = false) -> GameState {
  let withConfigs = reduceGame(.initial, .applyPollConfigs([halfTimePoll]))
  let snap = snapshot(snapshotJson(lastSeq: 0, period: period, home: home, away: 0, adActive: adActive))
  return reduceGame(withConfigs, .applySnapshot(snap, reset: false))
}

private struct Unreadable: Error, CustomStringConvertible {
  let text: String
  var description: String { "iOS could not read \(text) as a state message" }
}

private func apply(_ state: GameState, _ text: String) throws -> GameState {
  switch parseLiveMessage(text) {
  case .snapshot(let snapshot, let reset)?: return reduceGame(state, .applySnapshot(snapshot, reset: reset))
  case .event(let event)?: return reduceGame(state, .applyEvents([event]))
  default: throw Unreadable(text: text)
  }
}

/// The whole store over fakes: real clients, reducers and view model; fake sockets and HTTP, virtual time.
private final class Store {
  let time = VirtualTime()
  let transport = FakeTransport()
  private(set) var store: MatchStore!

  init() {
    store = MatchStore(
      settings: MatchSettings(member: "member-a", liveUrl: "http://sim.test:4000", voteUrl: "http://vote.test:4100"),
      liveTransport: transport,
      http: FakeHttp(time: time, pollsBody: pollsJson(halfTimePoll)),
      scheduler: time,
      monotonic: { 0 },
      newKey: { "member-a.\($0).key" }
    )
  }

  func liveSocket() -> FakeSocket { transport.sockets.last { $0.url.hasPrefix("ws://sim.test") }! }
  func voteSocket() -> FakeSocket { transport.sockets.last { $0.url.hasPrefix("ws://vote.test") }! }

  /// Starts the store: GET /polls and /time answer, both sockets open.
  func start() {
    store.start()
    time.run()
  }
}

private struct EventCase {
  let type: String
  let seq: Int
  let at: Int
  /// Only the payload fields iOS reads; none for the events it applies by type alone.
  let payload: PactBody?
  let before: GameState
  let then: (GameState) -> Void
}

final class LiveSimPactTests: XCTestCase {
  // One method for the whole pact (PactRecorder: --parallel may split methods across processes).
  func test_recordsThePactWithLiveSim() {
    let pact = PactRecorder(provider: "live-sim", test: self)
    snapshotWithAPollOpen(pact)
    snapshotWithReset(pact)
    resumed(pact)
    for c in eventCases { recordEvent(pact, c) }
    getPolls(pact)
    getTime(pact)
    XCTAssertEqual(pact.pact.recorded.count, 15)
    pact.write()
  }

  /// The store draws the score, the open poll and voting.
  private func snapshotWithAPollOpen(_ pact: PactRecorder) {
    let poll: PactBody = [
      "id": .string(pollId),
      "question": .string(question),
      "options": .eachLike(["id": .string("option-a"), "label": .string("Lumen Bay Lanterns")]),
      "state": "open",  // the client branches on it
      "opened_at_ms": .integer(2_760_000),
      "closes_at_ms": .integer(2_790_000),
    ]
    pact.message(
      "a snapshot with the half-time poll open",
      given: statePollOpen,
      [
        "type": "snapshot",
        "snapshot": snapshotBody(
          run: 1, virtualMs: 2_760_000, lastSeq: 6, score: (1, 0), period: "half_time", clock: 2_700_000, poll: poll),
      ]
    ) { text in
      let env = Store()
      env.start()
      env.liveSocket().send(text)
      env.voteSocket().send(VoteMsg.tallySnapshot())
      env.time.paint()
      let ui = env.store.state
      XCTAssertFalse(ui.connectionDown)
      XCTAssertEqual(ui.match?.homeScore, 1)
      XCTAssertEqual(ui.match?.awayScore, 0)
      XCTAssertEqual(ui.match?.period, periodLabel("half_time"))
      let shown = try XCTUnwrap(ui.poll, "polls.enabled is true and the poll is open: voting shows")
      XCTAssertEqual(shown.id, pollId)
      XCTAssertEqual(shown.question, question)
      XCTAssertEqual(shown.phase, .open)
      XCTAssertTrue(shown.selectable)
      env.store.stop()
    }
  }

  /// The client drops the old run (feed, polls) and starts again.
  private func snapshotWithReset(_ pact: PactRecorder) {
    let poll: PactBody = [
      "id": nil, "question": nil, "options": [], "state": "none", "opened_at_ms": nil, "closes_at_ms": nil,
    ]
    pact.message(
      "a snapshot with reset after a new run",
      given: stateNewRun,
      [
        "type": "snapshot",
        "reset": true,
        "snapshot": snapshotBody(
          run: 2, virtualMs: 0, lastSeq: 0, score: (0, 0), period: "pre_match", clock: 0, poll: poll),
      ]
    ) { text in
      let before = try apply(stateBefore("first_half"), Msg.event(event(1, "poll_open", ["poll_id": .string(pollId)])))
      XCTAssertEqual(before.feed.count, 1)
      let state = try apply(before, text)
      XCTAssertEqual(state.run, 2)
      XCTAssertEqual(state.feed, [])
      XCTAssertEqual(state.polls, [:])
      XCTAssertNil(state.currentPollId)
      XCTAssertEqual(state.match?.period, "pre_match")
    }
  }

  /// The store keeps its state and applies the events that follow.
  private func resumed(_ pact: PactRecorder) {
    pact.message(
      "a resume on the same run",
      given: stateResume,
      ["type": "resumed", "from_seq": .integer(1), "run": .integer(1)]
    ) { text in
      let env = Store()
      env.start()
      env.liveSocket().send(
        Msg.snapshot(snapshotJson(run: 1, lastSeq: 1, period: "first_half", home: 0, away: 0, adActive: false)))
      env.voteSocket().send(VoteMsg.tallySnapshot())
      env.time.paint()
      env.liveSocket().drop(1006)
      env.time.advance(250)
      let second = env.liveSocket()
      XCTAssertEqual(second.query, ["since": "1", "run": "1"])
      second.send(text)
      second.send(Msg.event(goal(2, "home", at: 754_000)))
      env.time.paint()
      let ui = env.store.state
      XCTAssertFalse(ui.connectionDown)
      XCTAssertEqual(ui.match?.homeScore, 1)
      XCTAssertEqual(ui.feed.first?.kind, .goal)
      env.store.stop()
    }
  }

  private var eventCases: [EventCase] {
    [
      EventCase(type: "match_start", seq: 1, at: 0, payload: nil, before: stateBefore("pre_match")) { s in
        XCTAssertEqual(s.match?.period, "first_half")
        XCTAssertEqual(s.feed.first?.text, "Kick-off")
      },
      EventCase(
        type: "goal", seq: 2, at: 754_000,
        payload: ["team": "home", "scorer": .string("A. Brightwater")],  // team is switched on
        before: stateBefore("first_half", home: 0)
      ) { s in
        XCTAssertEqual(s.match?.score, Score(home: 1, away: 0))
        XCTAssertEqual(s.feed.first?.text, "Goal: Lumen Bay Lanterns (A. Brightwater). 1–0")
      },
      EventCase(type: "half_time", seq: 3, at: 2_700_000, payload: nil, before: stateBefore("first_half")) { s in
        XCTAssertEqual(s.match?.period, "half_time")
        XCTAssertEqual(s.feed.first?.text, "Half time")
      },
      EventCase(type: "ad_break_start", seq: 4, at: 2_700_000, payload: nil, before: stateBefore("half_time")) { s in
        XCTAssertTrue(s.adBreakActive)
        XCTAssertEqual(s.feed.first?.kind, .adBreakStart)
      },
      EventCase(
        type: "ad_break_end", seq: 5, at: 2_760_000, payload: nil, before: stateBefore("half_time", adActive: true)
      ) { s in
        XCTAssertFalse(s.adBreakActive)
        XCTAssertEqual(s.feed.first?.text, "Back to the match")
      },
      EventCase(
        type: "poll_open", seq: 6, at: 2_760_000, payload: ["poll_id": .string(pollId)],
        before: stateBefore("half_time")
      ) { s in
        XCTAssertEqual(s.currentPollId, pollId)
        XCTAssertEqual(s.polls[pollId], PollRuntime(phase: .open, openedAtMs: 2_760_000, closesAtMs: 2_790_000))
        XCTAssertEqual(s.feed.first?.text, "Poll open: \(question)")
      },
      EventCase(
        type: "poll_close", seq: 7, at: 2_790_000, payload: ["poll_id": .string(pollId)],
        before: stateBefore("half_time")
      ) { s in
        XCTAssertEqual(s.polls[pollId]?.phase, .closed)
        XCTAssertEqual(s.feed.first?.text, "Poll closed: \(question)")
      },
      EventCase(type: "match_resume", seq: 8, at: 3_600_000, payload: nil, before: stateBefore("half_time")) { s in
        XCTAssertEqual(s.match?.period, "second_half")
      },
      EventCase(type: "match_end", seq: 10, at: 6_300_000, payload: nil, before: stateBefore("second_half")) { s in
        XCTAssertEqual(s.match?.period, "full_time")
        XCTAssertEqual(s.feed.first?.text, "Full time")
      },
      EventCase(
        type: "flag_change", seq: 11, at: 6_300_000,
        payload: ["name": .string("polls.enabled"), "enabled": .boolean(false)],
        before: stateBefore("full_time")
      ) { s in
        XCTAssertEqual(s.flags["polls.enabled"], false)
      },
    ]
  }

  private func recordEvent(_ pact: PactRecorder, _ c: EventCase) {
    var envelope: [String: PactBody] = [
      "id": .string("evt-" + String(repeating: "0", count: 4 - String(c.seq).count) + String(c.seq)),
      "seq": .integer(c.seq),
      "at": .integer(c.at),
      "type": .value(.string(c.type)),  // the client switches on it
    ]
    if let payload = c.payload { envelope["payload"] = payload }
    pact.message("a \(c.type) event", given: stateEvent(c.type), ["type": "event", "event": .object(envelope)]) {
      text in
      let state = try apply(c.before, text)
      XCTAssertEqual(state.appliedSeq, c.seq, c.type)
      c.then(state)
    }
  }

  /// The client knows every poll before its poll_open.
  private func getPolls(_ pact: PactRecorder) {
    pact.http(
      "a request for every poll",
      given: stateLoaded,
      request: PactRequest(method: "GET", path: "/polls"),
      response: PactResponse(
        status: 200,
        body: [
          "polls": .eachLike([
            "id": .string(pollId),
            "question": .string(question),
            "options": .eachLike(["id": .string("option-a"), "label": .string("Lumen Bay Lanterns")]),
            "duration_ms": .integer(30000),
          ])
        ]
      )
    ) { server in
      let time = VirtualTime()
      let api = MatchApi(
        settings: MatchSettings(member: "member-a", liveUrl: "http://sim.test", voteUrl: "http://vote.test"),
        http: server(time))
      var result: Result<[PollConfigWire], any Error>?
      api.getPolls { result = $0 }
      time.run()
      let polls = try XCTUnwrap(result).get()
      XCTAssertEqual(
        polls,
        [
          PollConfigWire(
            id: pollId, question: question, options: [PollOption(id: "option-a", label: "Lumen Bay Lanterns")],
            durationMs: 30000)
        ]
      )
      XCTAssertEqual(reduceGame(.initial, .applyPollConfigs(polls)).pollConfigs[pollId]?.durationMs, 30000)
    }
  }

  /// The client syncs its server clock.
  private func getTime(_ pact: PactRecorder) {
    pact.http(
      "a request for the server time",
      given: stateLoaded,
      request: PactRequest(method: "GET", path: "/time"),
      response: PactResponse(
        status: 200,
        body: ["virtual_ms": .integer(0), "running": .boolean(false), "mode": .string("manual")]
      )
    ) { server in
      let time = VirtualTime()
      let api = MatchApi(
        settings: MatchSettings(member: "member-a", liveUrl: "http://sim.test", voteUrl: "http://vote.test"),
        http: server(time))
      var result: Result<TimeResponse, any Error>?
      api.getTime { result = $0 }
      time.run()
      XCTAssertEqual(try XCTUnwrap(result).get(), TimeResponse(virtualMs: 0, running: false, mode: "manual"))
    }
  }
}
