import Foundation
import MatchdayCore

/// A launch setting that is present but not valid. The app shows it on screen
/// instead of starting: a test (or a person) that passed a wrong URL must not
/// get a silently different app (android/app falls back; iOS fails visibly).
struct AppConfigError: Error, Equatable {
  let message: String
}

/// Where the app connects and who votes (android/app AppConfig).
///
/// Read from launch arguments (`-LIVE_URL <url>`, `-VOTE_URL <url>`,
/// `-MEMBER <id>`, the UserDefaults-style pairs XCUITest's `launchArguments`
/// pass) and from the environment (`LIVE_URL`, `VOTE_URL`, `MEMBER`); a launch
/// argument wins. Defaults: the net-switch proxies on the host, which the iOS
/// simulator shares (no 10.0.2.2 as on Android), and member-a.
struct AppConfig: Equatable, Sendable {
  static let defaultMember = "member-a"
  static let defaultLiveUrl = "http://127.0.0.1:5000"
  static let defaultVoteUrl = "http://127.0.0.1:5100"

  var member = defaultMember
  var liveUrl = defaultLiveUrl
  var voteUrl = defaultVoteUrl
  /// Debug builds only: `-MATCHDAY_TEST_HOOKS` turns the phase 4C test hooks on (ADR 0011).
  var testHooks = false

  var settings: MatchSettings { MatchSettings(member: member, liveUrl: liveUrl, voteUrl: voteUrl) }

  /// The member id rule vote-service accepts: 1-64 letters, digits or . _ : -
  private static let memberPattern = #"^[A-Za-z0-9._:-]{1,64}$"#
  /// An http(s) URL with a host and no spaces, query or fragment.
  private static let basePattern = #"^https?://[^/\s?#]+(/[^\s?#]*)?$"#

  static func parse(arguments: [String], environment: [String: String]) -> Result<AppConfig, AppConfigError> {
    var config = AppConfig()
    do {
      if let value = try setting("MEMBER", arguments, environment) {
        guard matches(value, memberPattern) else {
          throw AppConfigError(
            message: "MEMBER is not a valid member id (1-64 letters, digits or . _ : -): \"\(value)\""
          )
        }
        config.member = value
      }
      if let value = try setting("LIVE_URL", arguments, environment) {
        config.liveUrl = try baseUrl("LIVE_URL", value)
      }
      if let value = try setting("VOTE_URL", arguments, environment) {
        config.voteUrl = try baseUrl("VOTE_URL", value)
      }
    } catch let error as AppConfigError {
      return .failure(error)
    } catch {
      return .failure(AppConfigError(message: "\(error)"))
    }
    #if DEBUG
      config.testHooks = arguments.contains(TestHookNames.launchArgument)
    #endif
    return .success(config)
  }

  /// `-NAME value` from the arguments, else `NAME` from the environment, else nil.
  private static func setting(_ name: String, _ arguments: [String], _ environment: [String: String]) throws
    -> String?
  {
    if let index = arguments.firstIndex(of: "-\(name)") {
      guard index + 1 < arguments.count else { throw AppConfigError(message: "\(name) was given with no value") }
      return arguments[index + 1]
    }
    return environment[name]
  }

  private static func baseUrl(_ name: String, _ value: String) throws -> String {
    guard matches(value, basePattern) else {
      throw AppConfigError(message: "\(name) is not an http(s) base URL: \"\(value)\"")
    }
    var trimmed = Substring(value)
    while trimmed.hasSuffix("/") { trimmed = trimmed.dropLast() }
    return String(trimmed)
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return false }
    return regex.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) != nil
  }
}
