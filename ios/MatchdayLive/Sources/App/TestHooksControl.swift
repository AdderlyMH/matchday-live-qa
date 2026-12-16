#if DEBUG
  // Debug builds only (ADR 0011): a release build compiles none of this file.
  import Foundation

  /// The control channel of the vote hook (VoteHook) from another process:
  /// Darwin notifications. A phase 4C UI test, running in the XCUITest runner
  /// app on the same simulator, posts
  ///
  ///     CFNotificationCenterPostNotification(
  ///       CFNotificationCenterGetDarwinNotifyCenter(),
  ///       CFNotificationName("org.matchday.live.testhooks.hold-votes" as CFString), nil, nil, true)
  ///
  /// and the app holds (or, with release-votes, releases) vote requests. No
  /// port, no file, no shared container: a notification has no payload, which
  /// is all a hold/release switch needs.
  enum TestHooksControl {
    @MainActor
    static func listen() {
      let center = CFNotificationCenterGetDarwinNotifyCenter()
      // Any stable pointer identifies the observer; the hook lives for the app's life.
      let observer = UnsafeRawPointer(Unmanaged.passUnretained(VoteHook.shared).toOpaque())
      for name in [TestHookNames.holdVotes, TestHookNames.releaseVotes] {
        CFNotificationCenterAddObserver(
          center,
          observer,
          { _, _, name, _, _ in
            let received = name?.rawValue as String?
            if received == TestHookNames.holdVotes {
              VoteHook.shared.hold()
            } else if received == TestHookNames.releaseVotes {
              VoteHook.shared.release()
            }
          },
          name as CFString,
          nil,
          .deliverImmediately
        )
      }
    }
  }
#endif
