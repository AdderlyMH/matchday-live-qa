import Foundation
import MatchdayTestKit
import XCTest

/// The iOS form of android's verifyScenarioNames and verifyNoFixedSleeps,
/// over the XCUITest sources (ios/MatchdayLive/UITests).
final class SourceRulesTests: XCTestCase {
  private let scenarios: [String: ScenarioInfo] = [
    "VOTE-001": ScenarioInfo(platforms: ["tv-web", "android", "ios"], orderBoth: false),
    "VOTE-003": ScenarioInfo(platforms: ["tv-web", "android", "ios"], orderBoth: true),
    "AXE-001": ScenarioInfo(platforms: ["tv-web"], orderBoth: false),
  ]

  private let good = """
    final class VoteTests: XCTestCase {
      func test_VOTE_001_memberVotesOnce() throws {}
      func test_VOTE_003_pollOpensAsAdEnds__a() throws { try run(.asEmitted) }
      func test_VOTE_003_pollOpensAsAdEnds__b() throws { try run(.reversedWithinTick) }
      private func run(_ arrival: Arrival) throws {}
      func test_preMatchHasNoAccessibilityIssues() throws {}
    }
    """

  func test_scenarioTestsNamedByTheRulePass() {
    XCTAssertEqual(ScenarioNames.check(files: ["VoteTests.swift": good], scenarios: scenarios), [])
    XCTAssertEqual(ScenarioNames.count(files: ["VoteTests.swift": good]), 3)
  }

  func test_aNameThatLooksLikeAScenarioButBreaksTheRuleFails() {
    let bad = """
      func testVOTE_001_noUnderscore() {}
      func test_VOTE001_noIdUnderscore() {}
      func test_VOTE_001_UpperCaseAfter() {}
      func test_VOTE_001() {}
      """
    XCTAssertEqual(
      ScenarioNames.check(files: ["A.swift": good + "\n" + bad], scenarios: scenarios),
      [
        "A.swift:8 testVOTE_001_noUnderscore: looks like a scenario test but is not test_<ID>_<camelCase>[__a|__b]",
        "A.swift:9 test_VOTE001_noIdUnderscore: looks like a scenario test but is not test_<ID>_<camelCase>[__a|__b]",
        "A.swift:10 test_VOTE_001_UpperCaseAfter: looks like a scenario test but is not test_<ID>_<camelCase>[__a|__b]",
        "A.swift:11 test_VOTE_001: looks like a scenario test but is not test_<ID>_<camelCase>[__a|__b]",
      ]
    )
  }

  func test_anUnknownScenarioOrOneThatDoesNotListIosFails() {
    let text = good + "\nfunc test_VOTE_099_typo() {}\nfunc test_AXE_001_webOnly() {}\n"
    XCTAssertEqual(
      ScenarioNames.check(files: ["A.swift": text], scenarios: scenarios),
      [
        "A.swift:8 test_VOTE_099_typo: VOTE-099 is not in test-plan/scenarios",
        "A.swift:9 test_AXE_001_webOnly: AXE-001 does not list ios",
      ]
    )
  }

  func test_orderBothNeedsBothSuffixesAndOthersNone() {
    let text = """
      func test_VOTE_001_once__a() {}
      func test_VOTE_003_pollOpensAsAdEnds() {}
      func test_VOTE_003_pollOpensAsAdEnds__a() {}
      """
    XCTAssertEqual(
      ScenarioNames.check(files: ["A.swift": text], scenarios: scenarios),
      [
        "A.swift:1 test_VOTE_001_once__a: VOTE-001 is not order: both, so no __a/__b suffix",
        "A.swift:2 test_VOTE_003_pollOpensAsAdEnds: VOTE-003 is order: both, so the name ends in __a or __b",
        "VOTE-003 lists ios and is order: both, but has no __b test",
      ]
    )
  }

  func test_anIosScenarioWithNoTestFails() {
    XCTAssertEqual(
      ScenarioNames.check(files: ["A.swift": "func test_VOTE_001_once() {}"], scenarios: scenarios),
      [
        "VOTE-003 lists ios and is order: both, but has no __a test",
        "VOTE-003 lists ios and is order: both, but has no __b test",
      ]
    )
    XCTAssertEqual(
      ScenarioNames.check(files: [:], scenarios: ["VOTE-001": scenarios["VOTE-001"]!]),
      ["VOTE-001 lists ios but has no test"]
    )
  }

  func test_fixedSleepsAreFoundAndCommentsAreNot() {
    let text = """
      sleep(1)
      usleep(100)
      Thread.sleep(forTimeInterval: 1)
      try await Task.sleep(nanoseconds: 1)
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) {}
      nanosleep(nil, nil)
      // sleep(1) in a comment is fine
      let a = waitForExistence(timeout: 20)  // a bound on a condition
      """
    XCTAssertEqual(
      NoFixedSleeps.check(files: ["A.swift": text]),
      [
        "A.swift:1 sleep(",
        "A.swift:2 usleep(",
        "A.swift:3 Thread.sleep",
        "A.swift:4 Task.sleep",
        "A.swift:5 asyncAfter",
        "A.swift:6 nanosleep(",
      ]
    )
  }

  /// FOCUS-001's first CI run: matching(identifier: "poll-dismiss") found the
  /// 1 pt testhook-focus element, whose label was "poll-dismiss", and tapped it.
  /// matching(identifier:) and query subscripts also match labels; the UI tests
  /// find elements by the identifier predicate only.
  func test_elementQueriesThatAlsoMatchLabelsAreFound() {
    let text = """
      app.descendants(matching: .any).matching(identifier: id)
      XCTAssertFalse(app.buttons[id].exists)
      app.staticTexts["announcer"].label
      app.descendants(matching: .any)["poll-panel"]
      app.children(matching: .button) ["x"]
      // app.buttons[id] in a comment is fine
      app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@", id))
      let after = frames[lastAd + 1]
      held = object["held"] as? Int ?? 0
      app.buttons.element(boundBy: 0)
      """
    XCTAssertEqual(
      ElementQueries.check(files: ["A.swift": text]),
      [
        "A.swift:1 matching(identifier:)",
        "A.swift:2 a query subscript",
        "A.swift:3 a query subscript",
        "A.swift:4 a query subscript",
        "A.swift:5 a query subscript",
      ]
    )
  }

  func test_scenarioFilesAreReadForIdPlatformsAndOrderBoth() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("scenarios-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    try "id: VOTE-003\nplatforms: [tv-web, android, ios]\nsteps:\n  - at: t+0ms\n    order: both # comment\n"
      .write(to: dir.appendingPathComponent("VOTE-003.yaml"), atomically: true, encoding: .utf8)
    try "id: AXE-001\nplatforms: [tv-web]\n".write(
      to: dir.appendingPathComponent("AXE-001.yaml"), atomically: true, encoding: .utf8)
    try "not a scenario".write(to: dir.appendingPathComponent("README.md"), atomically: true, encoding: .utf8)
    XCTAssertEqual(
      try ScenarioNames.readScenarios(dir: dir),
      [
        "VOTE-003": ScenarioInfo(platforms: ["tv-web", "android", "ios"], orderBoth: true),
        "AXE-001": ScenarioInfo(platforms: ["tv-web"], orderBoth: false),
      ]
    )
  }

  func test_theCommandLineRunsEachCheckOnFolders() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("rules-\(UUID().uuidString)")
    let tests = root.appendingPathComponent("UITests/Scenarios")
    let plan = root.appendingPathComponent("scenarios")
    try FileManager.default.createDirectory(at: tests, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: plan, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    try "id: VOTE-001\nplatforms: [ios]\n".write(
      to: plan.appendingPathComponent("VOTE-001.yaml"), atomically: true, encoding: .utf8)
    try "func test_VOTE_001_once() {}\n".write(
      to: tests.appendingPathComponent("VoteTests.swift"), atomically: true, encoding: .utf8)

    var printed: [String] = []
    let uiTests = root.appendingPathComponent("UITests").path
    XCTAssertEqual(SourceRules.run(["names", uiTests, plan.path]) { printed.append($0) }, 0)
    XCTAssertEqual(SourceRules.run(["sleeps", uiTests]) { printed.append($0) }, 0)
    XCTAssertEqual(SourceRules.run(["queries", uiTests]) { printed.append($0) }, 0)
    XCTAssertEqual(
      printed,
      ["scenario-names: OK (1 scenario tests)", "no-fixed-sleeps: OK (1 files)", "element-queries: OK (1 files)"])

    try "func test_VOTE_001_once() { app.buttons[\"poll-dismiss\"].tap() }\n".write(
      to: tests.appendingPathComponent("VoteTests.swift"), atomically: true, encoding: .utf8)
    printed = []
    XCTAssertEqual(SourceRules.run(["queries", uiTests]) { printed.append($0) }, 1)
    XCTAssertEqual(
      printed,
      [
        "element-queries: Scenarios/VoteTests.swift:1 a query subscript"
          + " (it also matches labels: find elements with the identifier predicate)"
      ])
    printed = []
    XCTAssertEqual(SourceRules.run(["queries", root.appendingPathComponent("empty").path]) { printed.append($0) }, 1)
    XCTAssertEqual(printed, ["element-queries: no Swift files found (wrong folder?)"])

    try "func test_VOTE_001_once() { sleep(1) }\n".write(
      to: tests.appendingPathComponent("VoteTests.swift"), atomically: true, encoding: .utf8)
    printed = []
    XCTAssertEqual(SourceRules.run(["sleeps", uiTests]) { printed.append($0) }, 1)
    XCTAssertEqual(
      printed, ["no-fixed-sleeps: Scenarios/VoteTests.swift:1 sleep( (CLAUDE.md rule 4: wait on a condition)"])

    printed = []
    XCTAssertEqual(
      SourceRules.run(["names", uiTests, root.appendingPathComponent("none").path]) { printed.append($0) }, 1)
    XCTAssertTrue(printed.first?.hasPrefix("scenario-names: cannot read") == true, "\(printed)")
    printed = []
    XCTAssertEqual(SourceRules.run(["sleeps", root.appendingPathComponent("empty").path]) { printed.append($0) }, 1)
    XCTAssertEqual(printed, ["no-fixed-sleeps: no Swift files found (wrong folder?)"])
    printed = []
    XCTAssertEqual(SourceRules.run(["what"]) { printed.append($0) }, 2)
    XCTAssertEqual(printed, ["usage: names <UI test sources> <scenarios dir> | sleeps <dir>... | queries <dir>..."])
  }
}

/// Phase 7B (R-07, test-plan/FORMAT.md "Parity runs"): an iOS parity run is the
/// scenario test with `__<flag, dots as underscores>` at the very end, allowed
/// only for a flag the scenario runs on ios (parity_flags, and parity_platforms
/// when given), and then required next to each default test.
final class ParityNamesTests: XCTestCase {
  private let scenarios: [String: ScenarioInfo] = [
    "VOTE-003": ScenarioInfo(
      platforms: ["tv-web", "android", "ios"], orderBoth: true, parityFlags: ["overlay.v2"], parityRequired: true),
    "VOTE-001": ScenarioInfo(platforms: ["tv-web", "android", "ios"], orderBoth: false),
  ]

  func test_R07_parityTwinsNamedByTheRulePass() {
    let text = """
      func test_VOTE_001_once() {}
      func test_VOTE_003_pollOpens__a() {}
      func test_VOTE_003_pollOpens__b() {}
      func test_VOTE_003_pollOpens__a__overlay_v2() {}
      func test_VOTE_003_pollOpens__b__overlay_v2() {}
      """
    XCTAssertEqual(ScenarioNames.check(files: ["T.swift": text], scenarios: scenarios), [])
    XCTAssertEqual(ScenarioNames.count(files: ["T.swift": text]), 5)
  }

  func test_R07_aMissingTwinAndAFlagTheScenarioDoesNotRunOnIosFail() {
    let text = """
      func test_VOTE_001_once() {}
      func test_VOTE_001_once__overlay_v2() {}
      func test_VOTE_003_pollOpens__a() {}
      func test_VOTE_003_pollOpens__b() {}
      func test_VOTE_003_pollOpens__a__overlay_v2() {}
      """
    XCTAssertEqual(
      ScenarioNames.check(files: ["T.swift": text], scenarios: scenarios),
      [
        "T.swift:2 test_VOTE_001_once__overlay_v2: VOTE-001 does not run overlay.v2 on ios (parity_flags, parity_platforms)",
        "VOTE-003 runs overlay.v2 on ios, but test_VOTE_003_pollOpens__b has no twin test_VOTE_003_pollOpens__b__overlay_v2",
      ])
  }

  func test_R07_parityFlagsAreReadWithParityPlatforms() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("parity-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let files = [
      "A-001": "id: A-001\nplatforms: [tv-web, ios]\nparity_flags: [overlay.v2] # c\nparity_platforms: [tv-web, ios]\n",
      "B-001":
        "id: B-001\nplatforms: [tv-web, ios]\nparity_flags: [overlay.v2]\nparity_platforms: [tv-web] # web only\n",
      "C-001": "id: C-001\nplatforms: [ios]\nparity_flags: [overlay.v2]\n",
    ]
    for (name, text) in files {
      try text.write(to: dir.appendingPathComponent("\(name).yaml"), atomically: true, encoding: .utf8)
    }
    let read = try ScenarioNames.readScenarios(dir: dir)
    XCTAssertEqual(read["A-001"]?.parityFlags, ["overlay.v2"])
    XCTAssertEqual(read["A-001"]?.parityRequired, true)
    XCTAssertEqual(read["B-001"]?.parityFlags, [], "parity_platforms leaves ios out")
    XCTAssertEqual(read["C-001"]?.parityFlags, ["overlay.v2"], "no parity_platforms: allowed everywhere")
    XCTAssertEqual(read["C-001"]?.parityRequired, false, "no parity_platforms: required nowhere")
  }
}
