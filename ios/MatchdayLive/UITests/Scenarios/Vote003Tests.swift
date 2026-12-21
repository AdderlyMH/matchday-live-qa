import MatchdayTestKit
import XCTest

/// VOTE-003 (order: both): __a delivers same-tick events as emitted, __b in
/// reverse (poll_open, seq 2, reaches the app before ad_break_end, seq 1).
@MainActor
final class Vote003Tests: MatchdayUITestCase {
  func test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a() throws {
    try pollOpensExactlyAsAdBreakEnds(.asEmitted, .v1)
  }

  func test_VOTE_003_pollOpensExactlyAsAdBreakEnds__b() throws {
    try pollOpensExactlyAsAdBreakEnds(.reversedWithinTick, .v1)
  }

  // Parity runs (R-07, test-plan/FORMAT.md): the same steps with overlay.v2 on from the start.

  func test_VOTE_003_pollOpensExactlyAsAdBreakEnds__a__overlay_v2() throws {
    try pollOpensExactlyAsAdBreakEnds(.asEmitted, .v2)
  }

  func test_VOTE_003_pollOpensExactlyAsAdBreakEnds__b__overlay_v2() throws {
    try pollOpensExactlyAsAdBreakEnds(.reversedWithinTick, .v2)
  }

  private func pollOpensExactlyAsAdBreakEnds(_ arrival: Arrival, _ overlay: Overlay) throws {
    let variant = arrival == .asEmitted ? "a" : "b"
    let s = try start(
      Env.vote003, arrival: arrival, overlay: overlay, traced: Traced(scenario: "VOTE-003", variant: variant))
    XCTAssertTrue(exists("ad-overlay"), "the ad break plays at scenario start")

    // t+0ms ad_break_end and poll_open, same tick, in the session's arrival order
    let emitted = try s.advanceTo(0)
    XCTAssertEqual(emitted.map(\.type), ["ad_break_end", "poll_open"], "seq order never changes")
    waitForGone("ad-overlay")
    waitForText("player-state", "playing")
    waitForExists("poll-panel")
    assertPollAppearsWithinOneFrameOfTheAdEnding()
    for option in ["a", "b", "c"] {
      XCTAssertTrue(exists("poll-option--option-\(option)"), "option \(option) is shown")
    }
    assertFirstOptionHasFocusAndIsReadFirst()
    XCTAssertEqual(text("poll-countdown"), "0:30", "the countdown by the server clock (manual mode: frozen at t+0)")
    XCTAssertEqual(count("poll-panel"), 1, "exactly one poll panel")

    // t+2000ms DOWN (mobile: the scenario says the test taps option-b directly at OK)
    try s.advanceTo(2000)
    // t+2100ms OK (mobile: tap)
    try s.advanceTo(2100)
    holdVotes()
    tap("poll-option--option-b")
    waitForVoteRequests(1)
    waitForText("poll-vote-status", "Vote sent")
    releaseVotes()
    waitForText("poll-vote-status", "Voted")
    let counted = try stack.votes(from: "member-a")
    XCTAssertEqual(counted.map { "\($0.pollId) \($0.optionId)" }, ["poll-1 option-b"])

    // t+30000ms poll_close
    try s.advanceTo(30000)
    waitForText("poll-results-label", "Results")
    assertOptionsAreResultRows()
    waitForFocus("poll-dismiss")  // focus moves to a visible element (FocusPlan: poll-dismiss)
    assertFocusIsOnAVisibleElement()
  }
}
