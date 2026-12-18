import XCTest

@testable import MatchdayCore

/// Port of android/core MessagesTest: loose parsing, never a crash (R-08).
final class MessagesTests: XCTestCase {
  func test_parsesASnapshotWithAndWithoutReset() {
    XCTAssertEqual(parseLiveMessage(Msg.snapshot()), .snapshot(snapshot(), reset: false))
    guard case .snapshot(let parsed, let reset)? = parseLiveMessage(Msg.snapshot(reset: true)) else {
      return XCTFail("not a snapshot")
    }
    XCTAssertTrue(reset)
    XCTAssertEqual(parsed.run, 1)
    XCTAssertEqual(parsed.match.period, "half_time")
    XCTAssertEqual(parsed.match.score, Score(home: 1, away: 0))
    XCTAssertEqual(parsed.flags, ["polls.enabled": true])
  }

  func test_parsesResumedAndEventMessages() {
    XCTAssertEqual(parseLiveMessage(Msg.resumed(7, run: 2)), .resumed(fromSeq: 7, run: 2))
    XCTAssertEqual(parseLiveMessage(Msg.event(goal(3, "home"))), .event(goal(3, "home")))
  }

  /// live-sim's run ids are wall-clock ms since phase 6A (docs/adr/0014): 13 digits, beyond 32 bits.
  func test_R02_aWallClockRunIdBeyond32BitsParsesExactly() {
    let run = 1_797_000_005_000
    guard case .snapshot(let parsed, _)? = parseLiveMessage(Msg.snapshot(snapshotJson(run: run))) else {
      return XCTFail("not a snapshot")
    }
    XCTAssertEqual(parsed.run, run)
    XCTAssertEqual(parseLiveMessage(Msg.resumed(3, run: run)), .resumed(fromSeq: 3, run: run))
  }

  func test_R08_unknownFieldsAreIgnoredAtEveryLevel() {
    let text =
      #"{"type":"event","trace":"x","event":{"id":"evt-0001","seq":1,"at":0,"type":"ad_break_end","payload":{},"source":"studio-2"}}"#
    XCTAssertEqual(parseLiveMessage(text), .event(event(1, "ad_break_end")))
    guard case .object(var fields) = snapshotJson() else { return XCTFail("fixture") }
    fields["weather"] = "rain"
    let message = JSONValue.object(["type": "snapshot", "snapshot": .object(fields)]).jsonText
    XCTAssertEqual(parseLiveMessage(message), .snapshot(snapshot(), reset: false))
  }

  func test_R08_anEventWithAnUnknownTypeStillParsesAndAMissingPayloadIsEmpty() {
    let text = #"{"type":"event","event":{"id":"evt-0009","seq":9,"at":5,"type":"var_check"}}"#
    XCTAssertEqual(parseLiveMessage(text), .event(event(9, "var_check", at: 5)))
  }

  func test_R08_aNewPeriodValueOrANonBooleanFlagDoesNotBreakTheSnapshot() {
    let json = snapshotJson(period: "extra_time", flags: ["polls.enabled": true, "overlay.theme": "dark", "x": 1])
    guard case .snapshot(let parsed, _)? = parseLiveMessage(Msg.snapshot(json)) else {
      return XCTFail("not a snapshot")
    }
    XCTAssertEqual(parsed.match.period, "extra_time")
    // A number is never read as a boolean (1 is not true), on every Foundation.
    XCTAssertEqual(parsed.flags, ["polls.enabled": true])
  }

  func test_R08_garbageUnknownTypesAndInvalidValuesAreIgnoredAsNilAndNeverThrown() {
    let bad = [
      "{oops",
      #"{"type":"heartbeat"}"#,
      #"{"hello":1}"#,
      "[]",
      "\"text\"",
      #"{"type":5}"#,
      #"{"type":"event","event":{"id":"evt-1","at":0,"type":"goal"}}"#,
      #"{"type":"event","event":{"id":"evt-1","seq":0,"at":0,"type":"goal"}}"#,
      #"{"type":"event","event":{"id":"evt-1","seq":1,"at":0,"type":"goal","payload":null}}"#,
      #"{"type":"snapshot","snapshot":{"last_seq":0}}"#,
      #"{"type":"snapshot","snapshot":\#(snapshotJson(run: 0).jsonText)}"#,
      #"{"type":"snapshot","snapshot":\#(snapshotJson(lastSeq: -1).jsonText)}"#,
      #"{"type":"snapshot","snapshot":\#(snapshotJson(home: -1).jsonText)}"#,
      #"{"type":"snapshot","snapshot":\#(snapshotJson(away: -2).jsonText)}"#,
      #"{"type":"resumed","from_seq":1,"run":0}"#,
      #"{"type":"resumed","from_seq":-1,"run":1}"#,
    ]
    for text in bad { XCTAssertNil(parseLiveMessage(text), text) }
  }

  func test_R08_toKnownEventTypesKnownEventsAndReturnsNilForUnknownTypesOrBadPayloads() {
    let g = goal(1, "away", "K. Ostrander")
    XCTAssertEqual(toKnownEvent(g), .goal(g, team: .away, scorer: "K. Ostrander"))
    let extra = event(1, "goal", ["team": "home", "extra": 1])
    XCTAssertEqual(toKnownEvent(extra), .goal(extra, team: .home, scorer: nil))
    XCTAssertNil(toKnownEvent(event(1, "goal", ["team": "neutral"])))
    XCTAssertNil(toKnownEvent(event(1, "goal", ["team": "home", "scorer": 7])))
    XCTAssertNil(toKnownEvent(event(1, "goal", ["team": 1])))
    XCTAssertNil(toKnownEvent(event(1, "poll_open")))
    XCTAssertNil(toKnownEvent(event(1, "poll_close", ["poll_id": 3])))
    XCTAssertEqual(toKnownEvent(flagOff(1)), .flagChange(flagOff(1), name: "polls.enabled", enabled: false))
    XCTAssertNil(toKnownEvent(event(1, "flag_change", ["name": "polls.enabled", "enabled": "no"])))
    XCTAssertNil(toKnownEvent(event(1, "flag_change", ["enabled": true])))
    XCTAssertNil(toKnownEvent(event(1, "var_check")))
    let simple: [(String, (LiveEvent) -> KnownEvent)] = [
      ("match_start", KnownEvent.matchStart),
      ("half_time", KnownEvent.halfTime),
      ("match_resume", KnownEvent.matchResume),
      ("match_end", KnownEvent.matchEnd),
      ("ad_break_start", KnownEvent.adBreakStart),
      ("ad_break_end", KnownEvent.adBreakEnd),
    ]
    for (type, make) in simple {
      let e = event(1, type)
      XCTAssertEqual(toKnownEvent(e), make(e), type)
      XCTAssertEqual(toKnownEvent(e)?.event, e, type)
    }
  }

  func test_parsesTallySnapshotPollStateAndTally() {
    XCTAssertEqual(
      parseVoteMessage(VoteMsg.tallySnapshot(VoteMsg.tallyJson())),
      .tallySnapshot([
        PollTallyWire(pollId: "poll-1", state: "open", counts: ["option-a": 1], total: 1, version: 1)
      ])
    )
    XCTAssertEqual(
      parseVoteMessage(VoteMsg.pollState("poll-1", "closed", 4)),
      .pollState(pollId: "poll-1", state: "closed", version: 4)
    )
    XCTAssertEqual(
      parseVoteMessage(VoteMsg.tally("poll-1", ["option-b": 2], 2, final: true)),
      .tally(pollId: "poll-1", counts: ["option-b": 2], total: 2, version: 2, final: true)
    )
  }

  func test_R08_unknownVoteMessagesUnknownFieldsBadValuesAndGarbageAreNil() {
    XCTAssertNil(parseVoteMessage(#"{"type":"leaderboard","rows":[]}"#))
    XCTAssertNil(parseVoteMessage("nope"))
    XCTAssertNil(parseVoteMessage(#"{"type":"tally","poll_id":"p"}"#))
    XCTAssertNil(parseVoteMessage(#"{"type":"tally","poll_id":"p","counts":{"a":-1},"total":0,"version":1}"#))
    XCTAssertNil(parseVoteMessage(#"{"type":"tally","poll_id":"p","counts":{},"total":-1,"version":1}"#))
    XCTAssertNil(parseVoteMessage(#"{"type":"tally","poll_id":"p","counts":{},"total":0,"version":-1}"#))
    XCTAssertNil(parseVoteMessage(#"{"type":"poll_state","poll_id":"p","state":"open","version":-1}"#))
    XCTAssertNil(parseVoteMessage(VoteMsg.tallySnapshot(VoteMsg.tallyJson(total: -1))))
    let withRegion = #"{"type":"tally","poll_id":"poll-1","counts":{"option-a":1},"total":1,"version":1,"region":"eu"}"#
    XCTAssertEqual(
      parseVoteMessage(withRegion),
      .tally(pollId: "poll-1", counts: ["option-a": 1], total: 1, version: 1, final: nil)
    )
  }

  func test_R08_getPollsKeepsEveryValidPollAndDropsAPollWithABadShape() {
    XCTAssertEqual(parsePollsResponse(pollsJson(poll1)), [poll1])
    let mixed = pollsJson(poll1).replacingOccurrences(
      of: "]}",
      with: #",{"id":"poll-2"},{"id":"p3","question":"q","options":[],"duration_ms":5}]}"#
    )
    XCTAssertEqual(parsePollsResponse(mixed), [poll1])
    var zero = poll1
    zero.durationMs = 0
    XCTAssertEqual(parsePollsResponse(pollsJson(zero)), [])
    XCTAssertNil(parsePollsResponse(#"{"nope":true}"#))
    XCTAssertNil(parsePollsResponse("[]"))
    XCTAssertNil(parsePollsResponse(nil))
  }

  func test_getTimeParsesAndRejectsABadAnswer() {
    XCTAssertEqual(
      parseTimeResponse(#"{"virtual_ms":5,"running":true,"mode":"realtime","x":1}"#),
      TimeResponse(virtualMs: 5, running: true, mode: "realtime")
    )
    XCTAssertNil(parseTimeResponse(#"{"virtual_ms":"soon"}"#))
    XCTAssertNil(parseTimeResponse(nil))
  }

  func test_voteAcceptedAndErrorBodies() {
    XCTAssertEqual(
      parseVoteAccepted(accepted("option-b")),
      VoteAccepted(voteId: "vote-1", pollId: "poll-1", memberId: "member-a", optionId: "option-b", acceptedAtSeq: 2)
    )
    XCTAssertNil(parseVoteAccepted("{}"))
    XCTAssertNil(parseVoteAccepted(nil))
    XCTAssertNil(
      parseVoteAccepted(
        accepted("option-b").replacingOccurrences(of: #""accepted_at_seq":2"#, with: #""accepted_at_seq":-1"#)
      )
    )
    XCTAssertEqual(
      parseErrorBody(#"{"error":"already_voted","option_id":"option-a"}"#),
      ErrorBody(error: "already_voted", optionId: "option-a")
    )
    XCTAssertNil(parseErrorBody("boom"))
    XCTAssertNil(parseErrorBody(nil))
  }

  func test_anEventPayloadThatIsNotAnObjectMakesTheMessageUnreadable() {
    XCTAssertNil(parseLiveMessage(#"{"type":"event","event":{"id":"e","seq":1,"at":0,"type":"goal","payload":[1]}}"#))
    XCTAssertEqual(event(1, "x").payload, [:])
  }

  // Swift only: the JSON value type the parsers are built on.
  func test_jsonValuesRoundTripThroughTheirTextWithEscapes() {
    let value: JSONValue = [
      "s": "a \"quoted\" \\ line\nnext\t\u{01}/é",
      "n": nil,
      "b": false,
      "i": -12,
      "d": 1.5,
      "a": [1, "x", true],
    ]
    XCTAssertEqual(parseJSON(value.jsonText), value)
    XCTAssertEqual(JSONValue.string("a\"b\\c\n\r\t\u{08}\u{0C}\u{1F}").jsonText, #""a\"b\\c\n\r\t\b\f\u001f""#)
    XCTAssertEqual(JSONValue.object(["b": 1, "a": 2]).jsonText, #"{"a":2,"b":1}"#)
  }
}
