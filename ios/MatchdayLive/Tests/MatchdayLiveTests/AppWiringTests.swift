import MatchdayCore
import MatchdayNet
import XCTest

@testable import MatchdayLive

/// What the app starts with (AppWiring): a screen over the real network
/// adapters, the config error to show, or nothing while it hosts unit tests.
final class AppWiringTests: XCTestCase {
  func test_aValidLaunchBuildsTheScreenWithTheParsedConfig() {
    MainActor.assumeIsolated {
      let launch = AppWiring.launch(
        arguments: ["MatchdayLive", "-MEMBER", "member-b"],
        environment: [:],
        frames: QueueFrames(queue: .main)
      )
      guard case .ready(let viewModel, let config) = launch else { return XCTFail("\(launch)") }
      XCTAssertEqual(config.member, "member-b")
      XCTAssertTrue(viewModel.ui.connectionDown, "not started: nothing connects until the screen appears")
    }
  }

  func test_anInvalidLaunchSettingIsShownNotSilentlyReplaced() {
    MainActor.assumeIsolated {
      let launch = AppWiring.launch(
        arguments: ["MatchdayLive", "-LIVE_URL", "nope"],
        environment: [:],
        frames: QueueFrames(queue: .main)
      )
      guard case .invalid(let message) = launch else { return XCTFail("\(launch)") }
      XCTAssertEqual(message, #"LIVE_URL is not an http(s) base URL: "nope""#)
    }
  }

  func test_whileHostingUnitTestsTheAppStartsNoStream() {
    MainActor.assumeIsolated {
      let launch = AppWiring.launch(
        arguments: ["MatchdayLive"],
        environment: ["XCTestConfigurationFilePath": "/tmp/x.xctestconfiguration"],
        frames: QueueFrames(queue: .main)
      )
      guard case .unitTestHost = launch else { return XCTFail("\(launch)") }
    }
  }

  func test_theVoteHookIsInTheSessionOnlyWhenTheHooksAreOn() {
    XCTAssertTrue(AppWiring.protocolClasses(for: AppConfig()).isEmpty)
    var hooked = AppConfig()
    hooked.testHooks = true
    #if DEBUG
      XCTAssertTrue(AppWiring.protocolClasses(for: hooked).first == VoteRequestInterceptor.self)
    #else
      XCTAssertTrue(AppWiring.protocolClasses(for: hooked).isEmpty)
    #endif
  }

  func test_R11_theFocusRequestKeyChangesWhenFocusOrThePollPanelsShapeChanges() {
    let none = ScreenModel(UiState(focus: "feed-list"))
    let poll = PollView(
      id: "poll-1",
      question: "Q",
      phase: .open,
      options: [PollOptionView(id: "option-a", label: "A", count: 0, percent: 0, chosen: false)],
      total: 0,
      countdown: "0:30",
      voteStatus: "",
      selectable: true
    )
    let open = ScreenModel(UiState(poll: poll, focus: "poll-option--option-a"))
    var closedPoll = poll
    closedPoll.phase = .results
    let results = ScreenModel(UiState(poll: closedPoll, focus: "poll-dismiss"))
    let keys = [none.focusRequestKey, open.focusRequestKey, results.focusRequestKey]
    XCTAssertEqual(Set(keys).count, 3)
    // A new countdown value is not a reason to move VoiceOver focus.
    var later = poll
    later.countdown = "0:29"
    XCTAssertEqual(
      ScreenModel(UiState(poll: later, focus: "poll-option--option-a")).focusRequestKey, open.focusRequestKey)
  }
}
