import MatchdayCore
import XCTest

@testable import MatchdayLive

/// Launch configuration (android/app AppConfigTest, with iOS's rule that an
/// invalid value fails visibly instead of falling back).
final class AppConfigTests: XCTestCase {
  private func parse(_ arguments: [String] = [], _ environment: [String: String] = [:]) -> Result<
    AppConfig, AppConfigError
  > {
    AppConfig.parse(arguments: ["MatchdayLive"] + arguments, environment: environment)
  }

  func test_defaultsAreTheNetSwitchProxiesOnTheSharedHostNetworkAndMemberA() throws {
    let config = try parse().get()
    XCTAssertEqual(config.member, "member-a")
    XCTAssertEqual(config.liveUrl, "http://127.0.0.1:5000")
    XCTAssertEqual(config.voteUrl, "http://127.0.0.1:5100")
    XCTAssertFalse(config.testHooks)
    XCTAssertEqual(
      config.settings,
      MatchSettings(member: "member-a", liveUrl: "http://127.0.0.1:5000", voteUrl: "http://127.0.0.1:5100")
    )
  }

  func test_readsLaunchArgumentsAndDropsTrailingSlashes() throws {
    let config = try parse([
      "-LIVE_URL", "http://127.0.0.1:4000/", "-VOTE_URL", "https://vote.example.test/base//", "-MEMBER", "member-b",
    ]).get()
    XCTAssertEqual(config.liveUrl, "http://127.0.0.1:4000")
    XCTAssertEqual(config.voteUrl, "https://vote.example.test/base")
    XCTAssertEqual(config.member, "member-b")
  }

  func test_readsTheEnvironmentAndALaunchArgumentWinsOverIt() throws {
    let env = ["LIVE_URL": "http://127.0.0.1:7000", "VOTE_URL": "http://127.0.0.1:7100", "MEMBER": "member-c"]
    let fromEnv = try parse([], env).get()
    XCTAssertEqual(
      [fromEnv.liveUrl, fromEnv.voteUrl, fromEnv.member],
      ["http://127.0.0.1:7000", "http://127.0.0.1:7100", "member-c"])
    let both = try parse(["-MEMBER", "member-d"], env).get()
    XCTAssertEqual(both.member, "member-d")
    XCTAssertEqual(both.liveUrl, "http://127.0.0.1:7000")
  }

  func test_anInvalidValueFailsVisiblyNamingTheSettingAndTheValue() {
    let cases: [([String], String)] = [
      (["-MEMBER", ""], #"MEMBER is not a valid member id (1-64 letters, digits or . _ : -): """#),
      (["-MEMBER", "has space"], #"MEMBER is not a valid member id (1-64 letters, digits or . _ : -): "has space""#),
      (["-MEMBER", String(repeating: "m", count: 65)], "MEMBER is not a valid member id"),
      (["-MEMBER", "é"], "MEMBER is not a valid member id"),
      (["-LIVE_URL", "javascript:alert(1)"], #"LIVE_URL is not an http(s) base URL: "javascript:alert(1)""#),
      (["-LIVE_URL", "//evil.test"], "LIVE_URL is not an http(s) base URL"),
      (["-LIVE_URL", "ftp://x"], "LIVE_URL is not an http(s) base URL"),
      (["-LIVE_URL", "http://"], "LIVE_URL is not an http(s) base URL"),
      (["-VOTE_URL", "http://host/path?q=1"], "VOTE_URL is not an http(s) base URL"),
      (["-VOTE_URL", "http://host name"], "VOTE_URL is not an http(s) base URL"),
      (["-VOTE_URL"], "VOTE_URL was given with no value"),
    ]
    for (arguments, message) in cases {
      switch parse(arguments) {
      case .success(let config): XCTFail("\(arguments) was accepted as \(config)")
      case .failure(let error): XCTAssertTrue(error.message.hasPrefix(message), "\(arguments): \(error.message)")
      }
    }
    XCTAssertThrowsError(try parse([], ["LIVE_URL": "nope"]).get())
  }

  func test_a64CharacterMemberWithEveryAllowedCharacterIsAccepted() throws {
    let member = "Ab0._:-" + String(repeating: "x", count: 57)
    XCTAssertEqual(try parse(["-MEMBER", member]).get().member, member)
  }

  func test_otherLaunchArgumentsAreIgnored() throws {
    let config = try parse(["-AppleLanguages", "(en)", "-NSDoubleLocalizedStrings", "YES"]).get()
    XCTAssertEqual(config.member, "member-a")
  }

  func test_theTestHooksArgumentTurnsHooksOnInDebugBuildsOnly() throws {
    let config = try parse(["-MATCHDAY_TEST_HOOKS"]).get()
    #if DEBUG
      XCTAssertTrue(config.testHooks)
    #else
      XCTAssertFalse(config.testHooks)
    #endif
  }
}
