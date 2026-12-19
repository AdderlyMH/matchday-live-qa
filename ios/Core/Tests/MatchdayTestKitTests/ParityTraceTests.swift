import Foundation
import XCTest

@testable import MatchdayTestKit

/// The parity trace's iOS model (phase 7B, R-07, docs/adr/0015; the format is
/// test-plan/parity/src/trace.ts): what the UI tests fill and attach.
final class ParityTraceTests: XCTestCase {
  private let sim = "http://127.0.0.1:4000"
  private let vote = "http://127.0.0.1:4100"

  func test_R07_loadWithFlagsSetsThemAtLoad() throws {
    let fake = FakeSend(answers: [(200, #"{"snapshot":{"run":8,"last_seq":0}}"#)])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertEqual(try stack.load("vote-003-poll-on-ad-break-end", flags: ["overlay.v2": true]), 8)
    XCTAssertEqual(
      fake.requests,
      [
        Sent(
          "POST", "\(sim)/control/load",
          #"{"flags":{"overlay.v2":true},"scenario":"vote-003-poll-on-ad-break-end"}"#)
      ])
  }

  func test_R07_tallyVersionReadsThePollsVersion() throws {
    let fake = FakeSend(answers: [(200, #"{"id":"poll-1","state":"open","counts":{},"total":0,"version":4}"#)])
    let stack = StackClient(liveSimUrl: sim, voteUrl: vote, send: fake.send)
    XCTAssertEqual(try stack.tallyVersion("poll-1"), 4)
    XCTAssertEqual(fake.requests, [Sent("GET", "\(vote)/polls/poll-1", nil)])
  }

  func test_R03_voteRequestsAreNamedByServiceAndKeysAreNumberedInOrderOfFirstUse() {
    var normaliser = TraceRequests()
    let first = normaliser.vote(path: "/polls/poll-1/votes", key: "k-a", body: #"{"option_id":"option-b"}"#)
    XCTAssertEqual(first.method, "POST")
    XCTAssertEqual(first.path, "/vote/polls/poll-1/votes")
    XCTAssertEqual(first.headers, ["idempotency-key": "<key-1>"])
    XCTAssertEqual(
      normaliser.vote(path: "/polls/poll-1/votes", key: "k-a", body: nil).headers["idempotency-key"], "<key-1>")
    XCTAssertEqual(
      normaliser.vote(path: "/polls/poll-1/votes", key: "k-b", body: nil).headers["idempotency-key"], "<key-2>")
    XCTAssertEqual(normaliser.vote(path: "/polls/poll-1/votes", key: nil, body: nil).headers, [:])
  }

  func test_invariantsAnnouncementsAndFocusPaths() {
    XCTAssertEqual(countInvariants(newViolations: 0, first: nil), ["I1": 0, "I2": 0, "I3": 0, "I4": 0])
    XCTAssertEqual(
      countInvariants(newViolations: 2, first: "I1 ad-overlay and poll-panel together"),
      ["I1": 2, "I2": 0, "I3": 0, "I4": 0])
    XCTAssertEqual(newAnnouncements(before: "", seen: ["", "Poll open: Q", "Poll open: Q"]), ["Poll open: Q"])
    XCTAssertEqual(collapseRepeats(["a", "a", "b", "a"]), ["a", "b", "a"])
  }

  func test_R07_aTraceIsFormat1JsonNamedScenarioVariantAndOverlay() throws {
    var requests = TraceRequests()
    let step = TraceStep(
      index: 0, label: "launch", overlayVersion: "2", order: ["app-root", "ad-overlay"],
      elements: [
        "ad-overlay": TraceElement(tag: "other", path: "player-surface", visible: true, text: "Ad", attrs: [:])
      ],
      focus: "feed-list", focusPath: ["feed-list"], announcer: "", announced: [],
      invariants: countInvariants(newViolations: 0, first: nil),
      requests: [requests.vote(path: "/polls/poll-1/votes", key: "k", body: #"{"a":1}"#)], connections: [])
    let trace = Trace(
      platform: "ios", scenario: "VOTE-003", variant: "a", overlay: "v2",
      test: "test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a__overlay_v2", steps: [step])
    XCTAssertEqual(trace.fileName, "VOTE-003-a.v2.json")
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: trace.json()) as? [String: Any])
    XCTAssertEqual(json["format"] as? Int, 1)
    XCTAssertEqual(json["platform"] as? String, "ios")
    let steps = try XCTUnwrap(json["steps"] as? [[String: Any]])
    XCTAssertEqual((steps[0]["requests"] as? [[String: Any]])?.first?["body"] as? [String: Int], ["a": 1])
    XCTAssertTrue(steps[0]["connections"] is [Any])
    XCTAssertEqual((steps[0]["invariants"] as? [String: Int])?.keys.sorted(), ["I1", "I2", "I3", "I4"])
    var noVariant = trace
    noVariant.variant = nil
    XCTAssertEqual(noVariant.fileName, "VOTE-003.v2.json")
    XCTAssertTrue(json["variant"] is String)
    let none = try XCTUnwrap(JSONSerialization.jsonObject(with: noVariant.json()) as? [String: Any])
    XCTAssertTrue(none["variant"] is NSNull)
  }
}
