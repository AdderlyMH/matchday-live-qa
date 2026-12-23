#if DEBUG
  import MatchdayCore
  import XCTest

  @testable import MatchdayLive

  private let match = MatchView(
    homeName: "Lumen Bay Lanterns",
    awayName: "Ironvale Foxes",
    homeShort: "LBL",
    awayShort: "IVF",
    homeScore: 0,
    awayScore: 0,
    clock: "00:00",
    period: "First half"
  )

  private func openPoll() -> PollView {
    PollView(
      id: "poll-1",
      question: "Who will score next?",
      phase: .open,
      options: [
        PollOptionView(id: "option-a", label: "A", count: 0, percent: 0, chosen: false),
        PollOptionView(id: "option-b", label: "B", count: 0, percent: 0, chosen: false),
      ],
      total: 0,
      countdown: "0:30",
      voteStatus: "",
      selectable: true
    )
  }

  private func feed(_ ids: String...) -> [FeedItem] {
    ids.enumerated().map { FeedItem(id: $1, seq: $0 + 1, at: 0, kind: .goal, text: "Goal") }
  }

  private func screen(
    connected: Bool = true,
    ad: Bool = false,
    poll: PollView? = nil,
    feed items: [FeedItem] = []
  ) -> ScreenModel {
    ScreenModel(UiState(connectionDown: !connected, match: match, adVisible: ad, poll: poll, feed: items))
  }

  /// The in-app frame recorder (phase 4C, ADR 0012): what XCUITest cannot see
  /// (every frame, accessibility focus) checked inside the app on its own
  /// screen model, and read by the UI tests from `testhook-violations`.
  final class InvariantRecorderTests: XCTestCase {
    func test_aFrameListsTheIdsTheScreenShowsAndWhatCanTakeFocus() {
      let frame = FrameSample(
        screen: screen(poll: openPoll(), feed: feed("evt-0001")), focused: "poll-option--option-a")
      XCTAssertTrue(frame.present.contains("poll-panel"))
      XCTAssertTrue(frame.present.contains("poll-option--option-b"))
      XCTAssertTrue(frame.present.contains("poll-count--option-a"))
      XCTAssertTrue(frame.present.contains("feed-item--evt-0001"))
      XCTAssertFalse(frame.present.contains("ad-overlay"))
      XCTAssertFalse(frame.present.contains("connection-banner"))
      XCTAssertEqual(frame.focusable, ["poll-option--option-a", "poll-option--option-b", "feed-list"])
      XCTAssertEqual(frame.focused, "poll-option--option-a")
      XCTAssertEqual(FrameInvariants.check(frame, ready: true), [])
    }

    // The recorder self-test (android FrameRecorderSelfTest): each invariant can fire.

    func test_I1_adOverlayAndPollPanelInTheSameFrameIsAViolation() {
      // ScreenModel never builds this (the poll is dropped during an ad), so the frame is made by hand.
      let frame = FrameSample(
        present: ["ad-overlay", "poll-panel", "feed-list"], focusable: ["feed-list"], focused: "feed-list")
      XCTAssertEqual(
        FrameInvariants.check(frame, ready: true), ["I1 ad-overlay and poll-panel are present in the same frame"])
    }

    func test_I2_noFocusOrFocusOnAnElementThatIsGoneIsAViolationOnceReady() {
      let lost = FrameSample(screen: screen(poll: openPoll()), focused: nil)
      XCTAssertEqual(
        FrameInvariants.check(lost, ready: true),
        ["I2 no element has focus; focusable: poll-option--option-a, poll-option--option-b, feed-list"]
      )
      XCTAssertEqual(FrameInvariants.check(lost, ready: false), [], "not checked before the app is ready")
      let gone = FrameSample(screen: screen(), focused: "poll-option--option-a")
      XCTAssertEqual(
        FrameInvariants.check(gone, ready: true),
        ["I2 focus is on poll-option--option-a, which is not on screen; focusable: feed-list"]
      )
    }

    func test_I3_twoFeedRowsWithTheSameIdIsAViolation() {
      let frame = FrameSample(screen: screen(feed: feed("evt-0002", "evt-0002", "evt-0001")), focused: "feed-list")
      XCTAssertEqual(FrameInvariants.check(frame, ready: true), ["I3 feed-item--evt-0002 appears 2 times"])
    }

    func test_theRecorderCountsViolationsKeepsTheFirstAndChecksFocusOnlyOnceReady() {
      let recorder = InvariantRecorder()
      XCTAssertEqual(recorder.violationsValue, "0")
      // Before the first connection: the banner shows, focus is not checked yet.
      recorder.record(screen: screen(connected: false), focused: nil)
      XCTAssertFalse(recorder.ready)
      XCTAssertEqual(recorder.violationsValue, "0")
      // Ready: connected and a real match period.
      recorder.record(screen: screen(), focused: "feed-list")
      XCTAssertTrue(recorder.ready)
      recorder.record(screen: screen(poll: openPoll()), focused: nil)
      recorder.record(screen: screen(poll: openPoll()), focused: nil)
      XCTAssertEqual(recorder.frames, 4)
      XCTAssertEqual(
        recorder.violationsValue,
        "2: I2 no element has focus; focusable: poll-option--option-a, poll-option--option-b, feed-list"
      )
      // Ready stays true through a later reconnect: focus must hold then too.
      recorder.record(screen: screen(connected: false), focused: nil)
      XCTAssertTrue(recorder.ready)
      XCTAssertEqual(recorder.violationCount, 3)
    }

    func test_theTimelinesKeepEachChangeOfAdAndPollAnnouncementAndVoteStatus() throws {
      let recorder = InvariantRecorder()
      var voted = openPoll()
      voted.voteStatus = "Vote sent"
      let goal = "Goal for Lumen Bay Lanterns, A. Brightwater."
      recorder.record(screen: screen(ad: true), focused: "feed-list")
      recorder.record(screen: screen(ad: true), focused: "feed-list")
      recorder.record(screen: screen(poll: openPoll()), focused: "poll-option--option-a")
      recorder.record(screen: screen(poll: voted), focused: "poll-option--option-a")
      voted.voteStatus = "Voted"
      recorder.record(screen: screen(poll: voted), focused: "poll-option--option-a")
      recorder.record(
        screen: ScreenModel(UiState(connectionDown: false, match: match, announcement: goal)), focused: "feed-list")
      recorder.record(
        screen: ScreenModel(UiState(connectionDown: false, match: match, announcement: goal)), focused: "feed-list")
      XCTAssertEqual(recorder.timeline(.adAndPoll), ["ad", "poll", "-"])
      XCTAssertEqual(recorder.timeline(.voteStatus), ["", "Vote sent", "Voted"])
      XCTAssertEqual(recorder.timeline(.announcement), ["", goal], "the same text twice in a row is one announcement")
      let json = try XCTUnwrap(
        JSONSerialization.jsonObject(with: Data(recorder.framesValue.utf8)) as? [String: [String]])
      XCTAssertEqual(json["adAndPoll"], ["ad", "poll", "-"])
      XCTAssertEqual(json["voteStatus"], ["", "Vote sent", "Voted"])
      XCTAssertEqual(json["announcement"], ["", goal])
      XCTAssertEqual(recorder.violationsValue, "0")
    }

    /// Phase 7B, the first macOS run: PARITY-001 read ["-", "ad", "poll"] and
    /// failed "the ad until the poll". The "-" is the app before its first
    /// snapshot (connecting, nothing to show), not a frame of the show. The
    /// ready timeline starts with the first ready frame, as I2 does, so "the
    /// ad on every frame until the poll" is checked from the show's first frame.
    func test_R07_theReadyTimelineStartsWithTheFirstFrameOfTheShow() throws {
      let recorder = InvariantRecorder()
      recorder.record(screen: screen(connected: false), focused: nil)  // launching: "-"
      recorder.record(screen: screen(connected: false), focused: nil)
      recorder.record(screen: screen(ad: true), focused: "feed-list")  // the snapshot: ready, the ad
      recorder.record(screen: screen(ad: true), focused: "feed-list")  // a flip: the same screen
      recorder.record(screen: screen(poll: openPoll()), focused: "poll-option--option-a")
      XCTAssertEqual(recorder.timeline(.adAndPoll), ["-", "ad", "poll"], "every frame, as the CI run showed")
      XCTAssertEqual(recorder.timeline(.adAndPollReady), ["ad", "poll"], "the frames of the show")
      let json = try XCTUnwrap(
        JSONSerialization.jsonObject(with: Data(recorder.framesValue.utf8)) as? [String: [String]])
      XCTAssertEqual(json["adAndPollReady"], ["ad", "poll"])
    }

    /// A gap during the show still shows: a flip that dropped the ad for one frame.
    func test_R07_aFrameWithoutTheAdDuringTheShowStaysInTheReadyTimeline() {
      let recorder = InvariantRecorder()
      recorder.record(screen: screen(ad: true), focused: "feed-list")
      recorder.record(screen: screen(), focused: "feed-list")
      recorder.record(screen: screen(ad: true), focused: "feed-list")
      XCTAssertEqual(recorder.timeline(.adAndPollReady), ["ad", "-", "ad"])
    }

    /// R-01 "poll-panel is visible within one frame of ad-overlay being hidden":
    /// the recorder counts the frames showing neither between the last frame
    /// with the ad and the first frame with the poll (tv-web's recorder counts
    /// animation frames the same way). The timelines alone cannot: they keep
    /// changes, so one frame of "-" and ten look the same (the intermittent
    /// VOTE-003 [a] run on macOS: ["-", "ad", "-", "poll"]).
    func test_R01_theFramesBetweenTheAdAndThePollAreCounted() {
      let recorder = InvariantRecorder()
      recorder.record(screen: screen(ad: true), focused: "feed-list")
      recorder.record(screen: screen(poll: openPoll()), focused: "poll-option--option-a")
      XCTAssertEqual(recorder.pollAfterAdGaps, [0], "the poll in the frame the ad ended")

      let split = InvariantRecorder()
      split.record(screen: screen(ad: true), focused: "feed-list")
      split.record(screen: screen(), focused: "feed-list")
      split.record(screen: screen(poll: openPoll()), focused: "poll-option--option-a")
      XCTAssertEqual(split.pollAfterAdGaps, [1], "one frame with neither: within one frame")

      let late = InvariantRecorder()
      late.record(screen: screen(ad: true), focused: "feed-list")
      late.record(screen: screen(), focused: "feed-list")
      late.record(screen: screen(), focused: "feed-list")
      late.record(screen: screen(poll: openPoll()), focused: "poll-option--option-a")
      XCTAssertEqual(late.pollAfterAdGaps, [2], "two frames with neither: later than the rule")
    }

    func test_R01_theGapsAreInTheFramesHookAndAPollWithoutAnAdBeforeHasNone() throws {
      let recorder = InvariantRecorder()
      recorder.record(screen: screen(), focused: "feed-list")
      recorder.record(screen: screen(poll: openPoll()), focused: "poll-option--option-a")
      XCTAssertEqual(recorder.pollAfterAdGaps, [], "no ad before it: nothing to measure")
      recorder.record(screen: screen(ad: true), focused: "feed-list")
      recorder.record(screen: screen(), focused: "feed-list")
      recorder.record(screen: screen(poll: openPoll()), focused: "poll-option--option-a")
      let json = try XCTUnwrap(
        JSONSerialization.jsonObject(with: Data(recorder.framesValue.utf8)) as? [String: [String]])
      XCTAssertEqual(json["pollAfterAdGaps"], ["1"])
    }

    func test_aTimelineKeepsTheLast50Changes() {
      let recorder = InvariantRecorder()
      for i in 0..<60 { recorder.record(screen: screen(ad: i % 2 == 0), focused: "feed-list") }
      XCTAssertEqual(recorder.timeline(.adAndPoll).count, 50)
    }

    func test_theScreenIsReadyWhenConnectedWithARealMatchPeriod() {
      XCTAssertTrue(screen().isReady)
      XCTAssertFalse(screen(connected: false).isReady)
      XCTAssertFalse(ScreenModel(UiState(connectionDown: false)).isReady, "no match yet: no period")
    }

    /// FOCUS-001's DOWN / UP on iOS: XCUITest cannot swipe VoiceOver, so the
    /// test asks the app (focus-next / focus-previous) to move its VoiceOver
    /// focus as a swipe would: to the next or previous focusable element, and
    /// to stay put at either end (VoiceOver does not wrap within the screen).
    func test_aFocusStepMovesThroughTheFocusableElementsInOrderAndStopsAtTheEnds() {
      let order = ["poll-option--option-a", "poll-option--option-b", "poll-option--option-c", "feed-list"]
      XCTAssertEqual(HookFocus.step(from: "poll-option--option-a", in: order, forward: true), "poll-option--option-b")
      XCTAssertEqual(HookFocus.step(from: "poll-option--option-b", in: order, forward: false), "poll-option--option-a")
      XCTAssertEqual(HookFocus.step(from: "feed-list", in: order, forward: true), "feed-list")
      XCTAssertEqual(HookFocus.step(from: "poll-option--option-a", in: order, forward: false), "poll-option--option-a")
      XCTAssertEqual(
        HookFocus.step(from: nil, in: order, forward: true), "poll-option--option-a", "no focus: the first")
      XCTAssertEqual(HookFocus.step(from: "gone", in: order, forward: false), "poll-option--option-a")
      XCTAssertNil(HookFocus.step(from: nil, in: [], forward: true))
    }

    func test_hookControlNamesAreStable() {
      // Posted by the UI tests from the test runner (another process on the same simulator).
      XCTAssertEqual(TestHookNames.focusNext, "org.matchday.live.testhooks.focus-next")
      XCTAssertEqual(TestHookNames.focusPrevious, "org.matchday.live.testhooks.focus-previous")
      XCTAssertEqual(TestHookNames.escape, "org.matchday.live.testhooks.escape")
      XCTAssertEqual(TestHookNames.reportActivity, "org.matchday.live.testhooks.report-activity")
    }

    func test_hookElementIdsAreStable() {
      // The UI tests read these ids from another process.
      XCTAssertEqual(TestHookIds.violations, "testhook-violations")
      XCTAssertEqual(TestHookIds.focus, "testhook-focus")
      XCTAssertEqual(TestHookIds.votes, "testhook-votes")
      XCTAssertEqual(TestHookIds.frames, "testhook-frames")
    }

    // MARK: the activity report (issue #31: is the screen still changing, or the app stalled, during an audit?)

    private func activity(_ recorder: InvariantRecorder) throws -> [String]? {
      let json = try XCTUnwrap(
        JSONSerialization.jsonObject(with: Data(recorder.framesValue.utf8)) as? [String: [String]])
      return json["activity"]
    }

    func test_noActivityIsShownUntilItIsAskedFor() throws {
      let recorder = InvariantRecorder()
      recorder.record(screen: screen(ad: true), focused: "feed-list", atMs: 0)
      XCTAssertNil(try activity(recorder), "a value that changes by itself would keep the screen from settling")
    }

    func test_theActivityReportCountsFramesScreenChangesAndTheLongestGap() throws {
      let recorder = InvariantRecorder()
      let still = screen(ad: true)
      recorder.record(screen: still, focused: "feed-list", atMs: 0)
      recorder.reportActivity(atMs: 10)
      recorder.record(screen: still, focused: "feed-list", atMs: 16)
      recorder.record(screen: still, focused: "feed-list", atMs: 1016)
      recorder.record(screen: screen(), focused: "feed-list", atMs: 1032)
      recorder.reportActivity(atMs: 1040)
      XCTAssertEqual(
        try activity(recorder),
        ["report 2", "elapsedMs 1030", "frames 3", "screenChanges 1", "longestGapMs 1000"])
    }

    func test_aStallThatLastsUntilTheReportIsCounted() throws {
      let recorder = InvariantRecorder()
      recorder.record(screen: screen(ad: true), focused: "feed-list", atMs: 0)
      recorder.reportActivity(atMs: 0)
      recorder.reportActivity(atMs: 5000)
      XCTAssertEqual(
        try activity(recorder),
        ["report 2", "elapsedMs 5000", "frames 0", "screenChanges 0", "longestGapMs 5000"])
    }
  }
#endif
