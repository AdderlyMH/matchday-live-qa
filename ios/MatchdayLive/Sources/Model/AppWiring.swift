import Dispatch
import Foundation
import MatchdayCore
import MatchdayNet

/// What the app starts with: a running screen, or the reason it cannot start.
enum Launch {
  case ready(MatchViewModel, AppConfig)
  /// A launch setting was invalid (AppConfigError); the screen shows the message.
  case invalid(String)
  /// The app is only the host of its unit tests (MatchdayLiveTests): it starts no stream.
  case unitTestHost
}

/// Manual dependency injection (android/app AppGraph): the real store, on the
/// main queue, over URLSession. [frames] is the display-refresh FrameSource
/// (CADisplayLink in the app; Apple-only, so it is passed in).
enum AppWiring {
  /// The URLProtocols the app's URLSession uses: the vote hook in a debug build
  /// launched with -MATCHDAY_TEST_HOOKS, otherwise none. A release build has
  /// no hook at all (#if DEBUG).
  static func protocolClasses(for config: AppConfig) -> [AnyClass] {
    #if DEBUG
      if config.testHooks { return [VoteRequestInterceptor.self] }
    #endif
    return []
  }

  @MainActor
  static func makeStore(config: AppConfig, frames: any FrameSource) -> MatchStore {
    let session = makeSession(protocolClasses: protocolClasses(for: config))
    let main = QueueThread(.main)
    return MatchStore(
      settings: config.settings,
      liveTransport: URLSessionLiveTransport(session: session, thread: main),
      http: URLSessionHttpTransport(session: session, thread: main),
      scheduler: QueueScheduler(queue: .main, frames: frames),
      monotonic: systemMonotonicMs,
      newKey: createKeyMaker(member: config.member, random: systemRandomBytes)
    )
  }

  /// Reads the launch configuration and builds the screen, or the error to show.
  @MainActor
  static func launch(arguments: [String], environment: [String: String], frames: any FrameSource) -> Launch {
    // XCTest sets this in the app that hosts unit tests (not in an app XCUITest launches).
    if environment["XCTestConfigurationFilePath"] != nil { return .unitTestHost }
    switch AppConfig.parse(arguments: arguments, environment: environment) {
    case .failure(let error):
      return .invalid(error.message)
    case .success(let config):
      return .ready(MatchViewModel(store: makeStore(config: config, frames: frames)), config)
    }
  }
}
