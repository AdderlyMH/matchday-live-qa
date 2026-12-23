#if DEBUG
  // Debug builds only (ADR 0012): a release build compiles none of this file.
  //
  // The in-app frame recorder of the phase 4C UI tests. XCUITest runs in
  // another process and sees the app only through accessibility snapshots it
  // takes when asked: it cannot see every frame, and it cannot see which
  // element holds VoiceOver focus. So the app checks the frame invariants
  // itself, on every display frame (a CADisplayLink in Sources/App), on its
  // own screen model and the id its @AccessibilityFocusState holds, and shows
  // the result as accessibility elements that exist only with
  // -MATCHDAY_TEST_HOOKS (TestHookIds). The invariants are android's
  // FrameInvariants (docs/adr/0008):
  //
  //   I1 (R-01) ad-overlay and poll-panel are never present together.
  //   I2 (R-11) once the app is ready, if anything can take focus, something
  //             on screen has it.
  //   I3 (R-04) no two feed rows share an id.

  import Foundation
  import MatchdayCore

  /// The ids of the hook elements the UI tests read (only with -MATCHDAY_TEST_HOOKS).
  enum TestHookIds {
    /// accessibilityValue: "0", or "<count>: <first violation>".
    static let violations = "testhook-violations"
    /// accessibilityValue: the shared id the app's VoiceOver focus state holds ("" for none).
    static let focus = "testhook-focus"
    /// accessibilityValue: VoteHook.votesJSON.
    static let votes = "testhook-votes"
    /// accessibilityValue: InvariantRecorder.framesValue (JSON: the ad / poll, vote status and
    /// announcement changes, frame by frame).
    static let frames = "testhook-frames"
    /// accessibilityValue: the overlay version the screen is drawn with, "1" or "2" (phase 7B, R-07).
    static let overlay = "testhook-overlay"
    /// accessibilityValue: the server time (ms) the screen is drawn with, "" before the first sample (phase 7B).
    static let clock = "testhook-clock"
  }

  /// FOCUS-001's DOWN / UP on iOS. XCUITest cannot drive VoiceOver's swipes,
  /// so the UI test posts focus-next / focus-previous and the app moves its
  /// VoiceOver focus the way a swipe would, through the same path VoiceOver
  /// takes (MatchScreen's focus binding, then MatchStore.focusMoved).
  enum HookFocus {
    /// The element a swipe from [current] reaches in [order]: the next or
    /// previous one, the same one at either end, the first if [current] is
    /// not in [order] (or nil); nil only when nothing can take focus.
    static func step(from current: String?, in order: [String], forward: Bool) -> String? {
      guard let first = order.first else { return nil }
      guard let current, let index = order.firstIndex(of: current) else { return first }
      return order[min(max(index + (forward ? 1 : -1), 0), order.count - 1)]
    }
  }

  /// One frame as the invariants see it.
  struct FrameSample: Equatable, Sendable {
    /// Every shared id on screen.
    var present: [String]
    /// The ids that can take focus, in focus order.
    var focusable: [String]
    /// The id that holds focus, if any.
    var focused: String?

    init(present: [String], focusable: [String], focused: String?) {
      self.present = present
      self.focusable = focusable
      self.focused = focused
    }

    /// What [screen] puts on screen (the SwiftUI views draw exactly these
    /// ids, MatchScreen), with focus on [focused].
    init(screen: ScreenModel, focused: String?) {
      var focusable: [String] = []
      if let poll = screen.poll {
        focusable += poll.rows.filter(\.selectable).map(\.id)
        if poll.dismissText != nil { focusable.append(ElementIds.pollDismiss) }
      }
      focusable.append(ElementIds.feedList)
      self.init(present: screen.elementIds, focusable: focusable, focused: focused)
    }

    /// The frame's ad / poll state: "ad", "poll", "ad+poll" (an I1 frame) or "-".
    var adAndPoll: String {
      switch (present.contains(ElementIds.adOverlay), present.contains(ElementIds.pollPanel)) {
      case (true, true): "ad+poll"
      case (true, false): "ad"
      case (false, true): "poll"
      case (false, false): "-"
      }
    }
  }

  enum FrameInvariants {
    /// The violations in [frame]; I2 only once the app is [ready].
    static func check(_ frame: FrameSample, ready: Bool) -> [String] {
      var violations: [String] = []
      if frame.present.contains(ElementIds.adOverlay) && frame.present.contains(ElementIds.pollPanel) {
        violations.append("I1 ad-overlay and poll-panel are present in the same frame")
      }
      if ready && !frame.focusable.isEmpty {
        let focusable = frame.focusable.joined(separator: ", ")
        if let focused = frame.focused {
          if !frame.present.contains(focused) {
            violations.append("I2 focus is on \(focused), which is not on screen; focusable: \(focusable)")
          }
        } else {
          violations.append("I2 no element has focus; focusable: \(focusable)")
        }
      }
      var counts: [String: Int] = [:]
      for id in frame.present where id.hasPrefix(ElementIds.feedItem("")) { counts[id, default: 0] += 1 }
      for (id, count) in counts.sorted(by: { $0.key < $1.key }) where count > 1 {
        violations.append("I3 \(id) appears \(count) times")
      }
      return violations
    }
  }

  /// Counts violations frame by frame and keeps what the UI tests read.
  /// Used on the main thread only (the display link's).
  final class InvariantRecorder {
    static let timelineLimit = 50

    private(set) var frames = 0
    private(set) var violationCount = 0
    private(set) var firstViolation: String?
    /// Once the screen was ready (connected, a real match period), it stays so.
    private(set) var ready = false
    private var timelines: [Timeline: [String]] = [:]
    /// R-01, "poll-panel is visible within one frame of ad-overlay being hidden":
    /// for each poll that followed an ad, how many frames in between showed
    /// neither (0: the poll in the frame the ad ended). Oldest first.
    private(set) var pollAfterAdGaps: [Int] = []
    /// The last frame that showed the ad, while no poll has followed it yet.
    private var adSeenAt: Int?

    /// Diagnostics for an audit that times out (issue #31): since the last
    /// report, how many frames were drawn, how many of them showed another
    /// screen model, and the longest time without a frame (the main thread was
    /// busy or the simulator stalled). It sees the screen model, not a layout
    /// that SwiftUI repeats by itself. Only shown when asked for: a value that
    /// changes on its own would keep the screen from settling.
    private var activityReports = 0
    private var activity: [String]?
    private var activityFrom: Int?
    private var activityFrames = 0
    private var activityChanges = 0
    private var longestGapMs = 0
    private var lastFrameMs: Int?
    private var lastScreen: ScreenModel?

    /// What the recorder follows frame by frame (each list keeps its changes, not every frame).
    enum Timeline: String, CaseIterable {
      /// FrameSample.adAndPoll: for "poll-panel within one frame of ad-overlay hidden".
      case adAndPoll
      /// The same, from the first frame the screen was ready (phase 7B): the frames
      /// of the show, without the launch frames before the first snapshot ("-").
      case adAndPollReady
      /// poll-vote-status while a poll shows: "Vote sent then Voted", "never Could not send vote".
      case voteStatus
      /// The announcer's text: "announced once", "not announced a second time".
      case announcement
    }

    /// [atMs] is a monotonic clock; without it only the activity's times are missing.
    func record(screen: ScreenModel, focused: String?, atMs: Int? = nil) {
      frames += 1
      activityFrames += 1
      if let last = lastScreen, last != screen { activityChanges += 1 }
      lastScreen = screen
      if let atMs {
        noteGap(until: atMs)
        lastFrameMs = atMs
      }
      if screen.isReady { ready = true }
      let frame = FrameSample(screen: screen, focused: focused)
      let found = FrameInvariants.check(frame, ready: ready)
      violationCount += found.count
      if firstViolation == nil { firstViolation = found.first }
      note(.adAndPoll, frame.adAndPoll)
      if frame.present.contains(ElementIds.adOverlay) {
        adSeenAt = frames
      } else if frame.present.contains(ElementIds.pollPanel), let ad = adSeenAt {
        pollAfterAdGaps.append(frames - ad - 1)
        adSeenAt = nil
      }
      if ready { note(.adAndPollReady, frame.adAndPoll) }
      if let poll = screen.poll { note(.voteStatus, poll.voteStatus) }
      note(.announcement, screen.announcement)
    }

    private func noteGap(until atMs: Int) {
      guard let last = lastFrameMs else { return }
      longestGapMs = max(longestGapMs, atMs - max(last, activityFrom ?? last))
    }

    /// Puts the activity since the last report into `framesValue` and starts counting again.
    func reportActivity(atMs: Int) {
      noteGap(until: atMs)
      activityReports += 1
      activity = [
        "report \(activityReports)", "elapsedMs \(atMs - (activityFrom ?? atMs))", "frames \(activityFrames)",
        "screenChanges \(activityChanges)", "longestGapMs \(longestGapMs)",
      ]
      activityFrom = atMs
      activityFrames = 0
      activityChanges = 0
      longestGapMs = 0
    }

    private func note(_ which: Timeline, _ value: String) {
      var list = timelines[which] ?? []
      guard list.last != value else { return }
      list.append(value)
      if list.count > Self.timelineLimit { list.removeFirst(list.count - Self.timelineLimit) }
      timelines[which] = list
    }

    /// The changes of [which], oldest first (the last 50).
    func timeline(_ which: Timeline) -> [String] { timelines[which] ?? [] }

    /// "0", or "<count>: <first violation>".
    var violationsValue: String {
      guard let first = firstViolation else { return "0" }
      return "\(violationCount): \(first)"
    }

    /// Every timeline as JSON, keys sorted: {"adAndPoll":[...],"adAndPollReady":[...],"announcement":[...],"voteStatus":[...]}.
    var framesValue: String {
      var document: [String: [String]] = [:]
      for which in Timeline.allCases { document[which.rawValue] = timeline(which) }
      document["pollAfterAdGaps"] = pollAfterAdGaps.map(String.init)
      if let activity { document["activity"] = activity }
      // Strings only: serialization cannot fail.
      let data = (try? JSONSerialization.data(withJSONObject: document, options: [.sortedKeys])) ?? Data()
      return String(decoding: data, as: UTF8.self)
    }
  }
#endif
