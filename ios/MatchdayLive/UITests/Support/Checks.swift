import XCTest

/// Expectations several scenarios share, written once (android Checks).
extension MatchdayUITestCase {
  /// "poll-panel is visible within one frame of ad-overlay being hidden, and
  /// never while ad-overlay is visible" (VOTE-003, VOTE-005, R-01), read as
  /// tv-web's test reads it (frames, not renders): the poll appears in the
  /// frame the ad ended or the next one. ad_break_end and poll_open are two
  /// WebSocket messages; when a display frame comes between them the app draws
  /// one frame with neither (the intermittent macOS runs), which the rule
  /// allows. From the app's recorder (every display frame, testhook-frames):
  /// never both (no "ad+poll", and I1 on every frame, testhook-violations), the
  /// first change after the last ad frame is the poll or one gap then the poll,
  /// and the gap the recorder counted is at most one frame.
  func assertPollAppearsWithinOneFrameOfTheAdEnding(file: StaticString = #filePath, line: UInt = #line) {
    let hook = hookFrames
    let frames = hook.adAndPoll
    XCTAssertFalse(frames.contains("ad+poll"), "never the poll with the ad: \(frames)", file: file, line: line)
    guard let lastAd = frames.lastIndex(where: { $0.hasPrefix("ad") }) else {
      return XCTFail("the frame timeline never had the ad overlay: \(frames)", file: file, line: line)
    }
    let after = Array(frames[(lastAd + 1)...].prefix(2))
    XCTAssertTrue(
      after.first == "poll" || after == ["-", "poll"],
      "after the ad, the poll (or one gap, then the poll): \(frames)", file: file, line: line)
    guard let gap = hook.pollAfterAdGaps.last else {
      return XCTFail("the recorder measured no poll after the ad: \(frames)", file: file, line: line)
    }
    XCTAssertLessThanOrEqual(
      gap, 1, "poll-panel within one frame of ad-overlay being hidden (frames with neither: \(gap))",
      file: file, line: line)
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
