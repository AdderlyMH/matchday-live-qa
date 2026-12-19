import MatchdayTestKit
import XCTest

/// FLAG-001 (kill switch) and FOCUS-001 (focus through open, swipes, Back, close, dismiss).
@MainActor
final class FlagAndFocusTests: MatchdayUITestCase {
  func test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting() throws {
    try pollsKillSwitch(.v1)
  }

  func test_FLAG_001_pollsKillSwitchHidesAnOpenPollAtOnceAndBlocksVoting__overlay_v2() throws {
    try pollsKillSwitch(.v2)
  }

  private func pollsKillSwitch(_ overlay: Overlay) throws {
    let s = try start(Env.vote003, overlay: overlay, traced: Traced(scenario: "FLAG-001"))

    // t+0ms ad_break_end, poll_open
    try s.advanceTo(0)
    waitForGone("ad-overlay")
    waitForExists("poll-panel")
    waitForFocus("poll-option--option-a")

    // t+5000ms flag_change polls.enabled=false (PUT /control/flags/polls.enabled)
    try s.advanceTo(5000)
    try setFlag("polls.enabled", enabled: false)
    waitForGone("poll-panel")  // no restart, no reload: the same app process
    XCTAssertEqual(app.state, .runningForeground)
    for option in ["a", "b", "c"] {
      XCTAssertFalse(exists("poll-option--option-\(option)"), "no poll-option--option-\(option)")
    }
    waitForFocus("feed-list")  // focus lands on a visible element; I2 checks it was never lost

    // t+6000ms OK (mobile: there is no option left to tap, which the step above checks)
    try s.advanceTo(6000)
    XCTAssertEqual(try stack.votes(from: "member-a"), [], "vote-service has no vote from member-a")
    XCTAssertFalse(exists("poll-vote-status"))
    XCTAssertEqual(hookVotes.votes.count, 0, "no vote request was sent")

    // t+30000ms poll_close: the panel stays hidden (the kill switch is still off)
    let emitted = try s.advanceTo(30000)
    let close = try XCTUnwrap(emitted.first { $0.type == "poll_close" }, "poll_close was emitted: \(emitted)")
    waitForFeedItem(close.id)  // the app applied poll_close
    XCTAssertFalse(exists("poll-panel"))
    XCTAssertFalse(exists("poll-results-label"))
  }

  /// FOCUS-001 on iOS. The scenario's keys have no XCUITest form here:
  /// - DOWN / UP are VoiceOver swipes, which XCUITest cannot drive (the
  ///   simulator has no VoiceOver), and tapping an option would vote. The
  ///   test posts focus-next / focus-previous and the app moves its VoiceOver
  ///   focus as a swipe would, through the same path (focus binding, then
  ///   MatchStore.focusMoved).
  /// - BACK is VoiceOver's escape gesture (two-finger Z), which XCUITest cannot
  ///   perform either; the test posts escape and the app runs the screen's
  ///   accessibility escape action.
  /// - OK on poll-dismiss is a tap.
  func test_FOCUS_001_focusFollowsThePollAndIsNeverLost() throws {
    try focusFollowsThePoll(.v1)
  }

  func test_FOCUS_001_focusFollowsThePollAndIsNeverLost__overlay_v2() throws {
    try focusFollowsThePoll(.v2)
  }

  private func focusFollowsThePoll(_ overlay: Overlay) throws {
    let s = try start(Env.vote003, overlay: overlay, traced: Traced(scenario: "FOCUS-001"))
    waitForFocus("feed-list")  // precondition: the ad break plays, focus is on feed-list

    // t+0ms ad_break_end
    try s.advanceTo(0)  // also emits poll_open (same tick)
    waitForGone("ad-overlay")
    assertFocusIsOnAVisibleElement()

    // t+0ms poll_open
    waitForExists("poll-panel")
    assertFirstOptionHasFocusAndIsReadFirst()

    // t+2000ms DOWN
    try s.advanceTo(2000)
    gesture(Hook.focusNext)
    waitForFocus("poll-option--option-b")

    // t+2100ms DOWN
    try s.advanceTo(2100)
    gesture(Hook.focusNext)
    waitForFocus("poll-option--option-c")

    // t+2200ms UP
    try s.advanceTo(2200)
    gesture(Hook.focusPrevious)
    waitForFocus("poll-option--option-b")

    // t+2300ms BACK: the app stays on the match screen and focus stays on a visible element
    try s.advanceTo(2300)
    gesture(Hook.escape)
    waitForExists("app-root")
    XCTAssertEqual(app.state, .runningForeground, "BACK did not leave the app")
    assertFocusIsOnAVisibleElement()

    // t+30000ms poll_close
    try s.advanceTo(30000)
    waitForText("poll-results-label", "Results")
    waitForFocus("poll-dismiss")

    // t+30100ms OK on poll-dismiss (mobile: activate it)
    try s.advanceTo(30100)
    tap("poll-dismiss")
    waitForGone("poll-panel")
    waitForFocus("feed-list")
  }
}
