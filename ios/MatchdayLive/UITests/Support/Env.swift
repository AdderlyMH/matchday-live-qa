import Foundation

/// Where the UI tests find the stack. The iOS simulator shares the Mac's
/// network, so everything is on the runner's 127.0.0.1 (the Android emulator
/// needs 10.0.2.2 for the same thing):
/// - live-sim :4000 and vote-service :4100 (Node processes on the macOS
///   runner, ADR 0012): the test's own control calls go here directly, so the
///   network switch never cuts them;
/// - the net-switch proxies :5000 (live-sim) and :5100 (vote-service) and its
///   control :5900: the app talks through the proxies.
enum Env {
  static let liveSimUrl = "http://127.0.0.1:4000"
  static let voteUrl = "http://127.0.0.1:4100"
  static let appLiveUrl = "http://127.0.0.1:5000"
  static let appVoteUrl = "http://127.0.0.1:5100"
  static let netSwitchUrl = "http://127.0.0.1:5900"

  /// Bounds a hang only: every wait is on a condition and ends as soon as it holds.
  static let wait: TimeInterval = 20

  /// Bounds the wait for the app to reconnect after the network comes back
  /// UP: its backoff is at most 5 s (ADR 0007), a connect refused while DOWN
  /// fails at once, and the handshake is fast on loopback; 30 s only bounds a hang.
  static let reconnectWait: TimeInterval = 30

  static let vote003 = "vote-003-poll-on-ad-break-end"
  static let fullMatch = "full-match-demo"
  static let pollDuringAd = "poll-during-ad-break"
  static let parity001 = "parity-001-overlay-flip-mid-ad"

  /// What match-period shows once the app has a match (element-ids.md).
  static let periods: Set<String> = ["Pre-match", "First half", "Half time", "Second half", "Full time"]
}

/// The debug-only hook elements and controls of the app (ADR 0012). The UI
/// tests run in another process and cannot import the app, so the strings
/// are repeated here; the app's unit tests pin the same strings.
enum Hook {
  static let violations = "testhook-violations"
  static let focus = "testhook-focus"
  static let votes = "testhook-votes"
  static let frames = "testhook-frames"
  /// Phase 7B: the overlay version the screen is drawn with ("1" or "2"), and its server time (ms).
  static let overlay = "testhook-overlay"
  static let clock = "testhook-clock"

  static let launchArgument = "-MATCHDAY_TEST_HOOKS"
  static let holdVotes = "org.matchday.live.testhooks.hold-votes"
  static let releaseVotes = "org.matchday.live.testhooks.release-votes"
  static let focusNext = "org.matchday.live.testhooks.focus-next"
  static let focusPrevious = "org.matchday.live.testhooks.focus-previous"
  static let escape = "org.matchday.live.testhooks.escape"
  static let reportActivity = "org.matchday.live.testhooks.report-activity"
}

/// One vote request as the app's vote hook recorded it (testhook-votes).
struct HookVote: Equatable {
  /// The request path, /polls/<id>/votes (phase 7B: the parity trace names requests by it).
  var path: String? = nil
  let key: String?
  let body: String?
  /// nil: no answer yet, or no answer at all (`error` says which).
  let status: Int?
  let replay: Bool
  let error: String?
}

/// testhook-votes, parsed.
struct HookVotes {
  let holding: Bool
  let held: Int
  let votes: [HookVote]

  init(json: String) {
    let object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
    holding = object["holding"] as? Bool ?? false
    held = object["held"] as? Int ?? 0
    votes = (object["votes"] as? [[String: Any]] ?? []).map {
      HookVote(
        path: $0["path"] as? String,
        key: $0["key"] as? String,
        body: $0["body"] as? String,
        status: $0["status"] as? Int,
        replay: $0["replay"] as? Bool ?? false,
        error: $0["error"] as? String
      )
    }
  }
}

/// testhook-frames, parsed: each timeline's changes, oldest first.
struct HookFrames {
  let adAndPoll: [String]
  /// adAndPoll from the first frame the screen was ready (phase 7B): the frames of the show.
  let adAndPollReady: [String]
  /// For each poll that followed an ad: the frames in between that showed neither (R-01: at most 1).
  let pollAfterAdGaps: [Int]
  let voteStatus: [String]
  let announcement: [String]
  /// The last activity report ("report 2", "frames 1800", ...); empty until one is asked for.
  let activity: [String]

  init(json: String) {
    let object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: [String]] ?? [:]
    adAndPoll = object["adAndPoll"] ?? []
    adAndPollReady = object["adAndPollReady"] ?? []
    pollAfterAdGaps = (object["pollAfterAdGaps"] ?? []).compactMap { Int($0) }
    voteStatus = object["voteStatus"] ?? []
    announcement = object["announcement"] ?? []
    activity = object["activity"] ?? []
  }

  /// How many times the announcer started to read a text containing [text].
  func announcements(containing text: String) -> Int { announcement.filter { $0.contains(text) }.count }
}
