#if DEBUG
  // Debug builds only (ADR 0011, 0012): a release build compiles none of this file.
  import Foundation

  /// The control channel of the test hooks from another process: Darwin
  /// notifications. A phase 4C UI test, running in the XCUITest runner app on
  /// the same simulator, posts
  ///
  ///     CFNotificationCenterPostNotification(
  ///       CFNotificationCenterGetDarwinNotifyCenter(),
  ///       CFNotificationName("org.matchday.live.testhooks.hold-votes" as CFString), nil, nil, true)
  ///
  /// and the app acts (TestHookNames): hold / release vote requests
  /// (VoteHook), move VoiceOver focus as a swipe would (focus-next,
  /// focus-previous), run the escape action (escape) and show the activity
  /// report (report-activity). No port, no file,
  /// no shared container: a notification has no payload, which is all a
  /// switch needs. The UI test sees the result in the hook elements.
  enum TestHooksControl {
    @MainActor
    static func listen() {
      let center = CFNotificationCenterGetDarwinNotifyCenter()
      // Any stable pointer identifies the observer; the hook lives for the app's life.
      let observer = UnsafeRawPointer(Unmanaged.passUnretained(VoteHook.shared).toOpaque())
      let names = [
        TestHookNames.holdVotes, TestHookNames.releaseVotes, TestHookNames.focusNext,
        TestHookNames.focusPrevious, TestHookNames.escape, TestHookNames.reportActivity,
      ]
      for name in names {
        CFNotificationCenterAddObserver(
          center,
          observer,
          { _, _, name, _, _ in
            guard let received = name?.rawValue as String? else { return }
            TestHooksControl.handle(received)
          },
          name as CFString,
          nil,
          .deliverImmediately
        )
      }
    }

    /// Votes are switched at once (VoteHook is thread-safe); screen commands go to the main actor.
    static func handle(_ name: String) {
      switch name {
      case TestHookNames.holdVotes: VoteHook.shared.hold()
      case TestHookNames.releaseVotes: VoteHook.shared.release()
      case TestHookNames.focusNext: command(.focusNext)
      case TestHookNames.focusPrevious: command(.focusPrevious)
      case TestHookNames.escape: command(.escape)
      case TestHookNames.reportActivity:
        DispatchQueue.main.async {
          MainActor.assumeIsolated { TestHookSampler.shared?.reportActivity() }
        }
      default: break
      }
    }

    private static func command(_ command: HookCommand) {
      DispatchQueue.main.async {
        MainActor.assumeIsolated { TestHookSampler.shared?.run(command) }
      }
    }
  }
#endif
