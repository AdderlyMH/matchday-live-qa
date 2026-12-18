import XCTest

/// Expectations several scenarios share, written once (android Checks).
extension MatchdayUITestCase {
  /// "poll-panel is visible within one frame of ad-overlay being hidden, and
  /// never while ad-overlay is visible": in the app's frame timeline (every
  /// display frame, testhook-frames), the first frame without the ad overlay
  /// already has the poll panel (no frame shows neither), and I1 (never both)
  /// is checked on every frame anyway (testhook-violations).
  func assertPollAppearsInTheFrameTheAdEnds(file: StaticString = #filePath, line: UInt = #line) {
    let frames = hookFrames.adAndPoll
    guard let lastAd = frames.lastIndex(where: { $0.hasPrefix("ad") }) else {
      return XCTFail("the frame timeline never had the ad overlay: \(frames)", file: file, line: line)
    }
    let after = frames.indices.contains(lastAd + 1) ? frames[lastAd + 1] : nil
    XCTAssertEqual(
      after, "poll", "the first frame without ad-overlay has poll-panel: \(frames)", file: file, line: line)
  }

  /// "poll-option--option-a has focus (on mobile, accessibility focus)": the
  /// app's VoiceOver focus is on option A (testhook-focus), option A is the
  /// first control in the accessibility order (the first a screen reader
  /// reaches), and the announcer holds "Poll open: <question>".
  func assertFirstOptionHasFocusAndIsReadFirst(file: StaticString = #filePath, line: UInt = #line) {
    waitForFocus("poll-option--option-a", file: file, line: line)
    XCTAssertEqual(
      app.buttons.element(boundBy: 0).identifier, "poll-option--option-a", "the first control in accessibility order",
      file: file, line: line)
    waitForText("announcer", "Poll open: Who will score next?", file: file, line: line)
  }

  /// "poll-option--* can no longer be selected": after close, each option is a result row, not a button.
  func assertOptionsAreResultRows(file: StaticString = #filePath, line: UInt = #line) {
    for option in ["a", "b", "c"] {
      let id = "poll-option--option-\(option)"
      XCTAssertTrue(exists(id), "\(id) is still shown as a result row", file: file, line: line)
      let button = app.buttons.matching(MatchdayUITestCase.byIdentifier(id)).firstMatch
      XCTAssertFalse(button.exists, "\(id) can no longer be selected", file: file, line: line)
    }
  }

  /// The focused element is on screen (focus is never lost).
  func assertFocusIsOnAVisibleElement(file: StaticString = #filePath, line: UInt = #line) {
    let focused = focusedId
    XCTAssertFalse(focused.isEmpty, "something has focus", file: file, line: line)
    XCTAssertTrue(exists(focused), "the focused element \(focused) is on screen", file: file, line: line)
  }

  /// Taps an element by id (the mobile form of OK / a vote).
  func tap(_ id: String) {
    tracer?.step("tap \(id)")
    steps.log("tap \(id)")
    element(id).tap()
  }

  /// A member action through a hook (a VoiceOver swipe, the escape gesture): one parity trace step.
  func gesture(_ name: String) {
    tracer?.step("gesture \(name.split(separator: ".").last.map(String.init) ?? name)")
    post(name)
  }

  /// Changes a flag through live-sim (a flag_change at the current virtual time): one parity trace step.
  func setFlag(_ name: String, enabled: Bool) throws {
    tracer?.step("flag \(name)=\(enabled)")
    try stack.setFlag(name, enabled: enabled)
  }
}
