import MatchdayTestKit
import XCTest

/// PARITY-001 (R-07, R-06, R-01; docs/adr/0015; android ParityTests):
/// overlay.v2 flips during an ad break and with the poll open, and nothing a
/// member sees changes. The flips are live-sim timeline events
/// (parity-001-overlay-flip-mid-ad). Run from both starting versions: from v1
/// every flip swaps the overlay (1, 2, 1, 2); from v2 the first flip changes
/// nothing (2, 2, 1, 2), and the two runs' traces are a parity pair.
@MainActor
final class ParityTests: MatchdayUITestCase {
  func test_PARITY_001_overlayFlipsMidAdBreakAndNothingTheMemberSeesChanges() throws {
    try flipsMidShow(.v1)
  }

  func test_PARITY_001_overlayFlipsMidAdBreakAndNothingTheMemberSeesChanges__overlay_v2() throws {
    try flipsMidShow(.v2)
  }

  /// What the screen shows, once two snapshots in a row agree.
  private func seen() -> ParityTracer.Seen {
    guard let tracer else { return ParityTracer.Seen() }
    var last = tracer.capture()
    var settled = last
    waitUntil("two equal snapshots") {
      let next = tracer.capture()
      defer { last = next }
      settled = next
      return next == last
    }
    return settled
  }

  /// Advances to [atMs] (a flag_change), then waits until overlay [version] is drawn with the new time.
  private func flip(_ s: Session, _ atMs: Int, version: String) throws {
    let emitted = try s.advanceTo(atMs)
    XCTAssertEqual(emitted.map(\.type), ["flag_change"])
    waitUntil("overlay v\(version) drawn at t+\(atMs)ms", detail: hookValue(Hook.overlay)) {
      self.hookValue(Hook.overlay) == version && self.hookValue(Hook.clock) == "\(atMs)"
    }
    XCTAssertEqual(hookVotes.votes.count, 0, "a flip sends no vote request")
  }

  private func flipsMidShow(_ overlay: Overlay) throws {
    let s = try start(Env.parity001, overlay: overlay, traced: Traced(scenario: "PARITY-001"))
    XCTAssertTrue(exists("ad-overlay"), "the ad break plays at scenario start")
    XCTAssertEqual(text("player-state"), "ad")
    waitForFocus("feed-list")
    let atStart = seen()

    // t+2000ms flag_change overlay.v2 on (seq 1), mid ad break: nothing a member sees changes.
    try flip(s, 2000, version: "2")
    XCTAssertEqual(seen(), atStart, "after overlay.v2 went on mid ad break")
    XCTAssertEqual(focusedId, "feed-list")

    // t+4000ms flag_change overlay.v2 off (seq 2), the kill switch: the state before the first flip.
    try flip(s, 4000, version: "1")
    XCTAssertEqual(seen(), atStart, "after the kill switch")

    // t+6000ms ad_break_end and poll_open (seq 3, 4), same tick.
    try s.advanceTo(6000)
    waitForGone("ad-overlay")
    waitForText("player-state", "playing")
    waitForExists("poll-panel")
    assertPollAppearsWithinOneFrameOfTheAdEnding()
    assertFirstOptionHasFocusAndIsReadFirst()
    XCTAssertEqual(text("poll-countdown"), "0:30")
    let open = seen()

    // t+8000ms flag_change overlay.v2 on (seq 5), with the poll open and focused.
    try flip(s, 8000, version: "2")
    waitForFocus("poll-option--option-a")
    // The only change: two seconds passed, so the countdown says 0:28 (the server clock, R-05).
    var expected = open
    expected.elements["poll-countdown"]?.text = "0:28"
    XCTAssertEqual(seen(), expected, "after overlay.v2 went on with the poll open")

    // The whole show from its first frame (the ready timeline; the launch frames before the
    // snapshot show neither, "-"): the ad on every frame through the three flips, then the
    // poll in the frame the ad ended, and nothing else. One announcement, no vote.
    let frames = hookFrames
    // The ad until the poll, through all three flips; at t+6000 the poll comes in the frame the
    // ad ended or the next one (R-01, "within one frame": a frame between the two messages of
    // that tick draws neither; the gap itself is bounded at t+6000 above).
    XCTAssertTrue(
      [["ad", "poll"], ["ad", "-", "poll"]].contains(frames.adAndPollReady),
      "the show frame by frame: \(frames.adAndPollReady) (every frame: \(frames.adAndPoll))")
    XCTAssertEqual(frames.announcements(containing: "Poll open"), 1, "announced once: \(frames.announcement)")
    XCTAssertEqual(try stack.votes(from: s.member), [], "a flip sends no vote")
  }
}
