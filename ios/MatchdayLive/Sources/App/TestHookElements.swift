#if DEBUG
  // Debug builds only (ADR 0012): a release build compiles none of this file,
  // and the ios-app job checks the release binary for "testhook".
  import MatchdayCore
  import QuartzCore
  import SwiftUI

  /// What the UI test asks the app to do through a Darwin notification (TestHooksControl).
  enum HookCommand: Equatable {
    case focusNext, focusPrevious, escape
  }

  /// Samples every display frame into the InvariantRecorder (Sources/Model)
  /// and publishes what the hook elements show. Exists only when the app was
  /// launched with -MATCHDAY_TEST_HOOKS.
  @MainActor
  @Observable
  final class TestHookSampler {
    /// The one sampler of the running app, for TestHooksControl's callbacks.
    static var shared: TestHookSampler?

    private(set) var violations = "0"
    /// The shared id the app's VoiceOver focus is on: the last one the app
    /// bound it to, or the last one VoiceOver moved it to. Without VoiceOver
    /// (the simulator has none) the system may read the focus state back as
    /// nil; that is not the app losing focus, so nil is not taken from it.
    private(set) var focus = ""
    private(set) var votes = ""
    private(set) var frames = ""
    /// The overlay version the screen is drawn with, "1" or "2" (phase 7B, R-07).
    private(set) var overlay = ""
    /// The server time (ms) the screen is drawn with, "" before the first sample (phase 7B).
    private(set) var clock = ""
    /// Bumped by each command; MatchScreen runs `lastCommand` when it changes.
    private(set) var commandSerial = 0
    @ObservationIgnored private(set) var lastCommand: HookCommand?

    @ObservationIgnored private let recorder = InvariantRecorder()
    @ObservationIgnored private let screen: @MainActor () -> ScreenModel
    @ObservationIgnored private let serverNow: @MainActor () -> Int?
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var target: FrameTarget?

    init(screen: @escaping @MainActor () -> ScreenModel, serverNow: @escaping @MainActor () -> Int? = { nil }) {
      self.screen = screen
      self.serverNow = serverNow
    }

    /// Starts sampling: one record per display refresh, for the app's life.
    func start() {
      guard link == nil else { return }
      let target = FrameTarget { [weak self] in self?.tick() }
      let link = CADisplayLink(target: target, selector: #selector(FrameTarget.fire))
      link.add(to: .main, forMode: .common)
      self.target = target
      self.link = link
    }

    /// The app bound VoiceOver focus to [id], or VoiceOver moved it there.
    func focusOn(_ id: String) {
      if focus != id { focus = id }
    }

    func run(_ command: HookCommand) {
      lastCommand = command
      commandSerial += 1
    }

    /// Shown with the next frame, in testhook-frames (InvariantRecorder.reportActivity).
    func reportActivity() { recorder.reportActivity(atMs: Self.nowMs) }

    private static var nowMs: Int { Int(CACurrentMediaTime() * 1000) }

    private func tick() {
      let drawn = screen()
      recorder.record(screen: drawn, focused: focus.isEmpty ? nil : focus, atMs: Self.nowMs)
      let version = String(drawn.overlayVersion)
      if overlay != version { overlay = version }
      let time = serverNow().map(String.init) ?? ""
      if clock != time { clock = time }
      let now = (recorder.violationsValue, VoteHook.shared.votesJSON, recorder.framesValue)
      if violations != now.0 { violations = now.0 }
      if votes != now.1 { votes = now.1 }
      if frames != now.2 { frames = now.2 }
    }
  }

  /// CADisplayLink's target (it needs an NSObject with an @objc selector).
  @MainActor
  private final class FrameTarget: NSObject {
    private let action: @MainActor () -> Void

    init(_ action: @escaping @MainActor () -> Void) { self.action = action }

    @objc func fire() { action() }
  }

  /// The hook elements the UI tests read by id: 1 pt, inside app-root, with
  /// the data in accessibilityValue only. The label stays the id: a label equal
  /// to a shared id (testhook-focus once read "poll-dismiss") made XCUITest find
  /// the hook element for that id (first CI run, FOCUS-001).
  struct TestHookElements: View {
    let sampler: TestHookSampler

    var body: some View {
      HStack(spacing: 0) {
        element(TestHookIds.violations, sampler.violations)
        element(TestHookIds.focus, sampler.focus)
        element(TestHookIds.votes, sampler.votes)
        element(TestHookIds.frames, sampler.frames)
        element(TestHookIds.overlay, sampler.overlay)
        element(TestHookIds.clock, sampler.clock)
      }
    }

    private func element(_ id: String, _ value: String) -> some View {
      Text(id)
        .font(.system(size: 1))
        .foregroundStyle(Color(Palette.background))
        .frame(width: 1, height: 1)
        .clipped()
        .accessibilityValue(value)
        .accessibilityIdentifier(id)
    }
  }
#endif
