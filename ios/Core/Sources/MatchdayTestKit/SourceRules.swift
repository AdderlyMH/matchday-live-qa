import Foundation

/// What the name check needs to know of a scenario file.
public struct ScenarioInfo: Sendable, Equatable {
  public let platforms: [String]
  /// A step has `order: both`: the platform needs an __a and a __b test.
  public let orderBoth: Bool
  /// Phase 7B: the flags the scenario may run with on ios (parity_flags, unless parity_platforms leaves ios out).
  public let parityFlags: [String]
  /// parity_platforms lists ios: every default test needs its twin for each flag.
  public let parityRequired: Bool

  public init(platforms: [String], orderBoth: Bool, parityFlags: [String] = [], parityRequired: Bool = false) {
    self.platforms = platforms
    self.orderBoth = orderBoth
    self.parityFlags = parityFlags
    self.parityRequired = parityRequired
  }
}

/// test-plan/FORMAT.md's name rule for iOS (the Swift side of android's
/// verifyScenarioNames): a scenario test is `test_<ID with underscore>_<camelCase>`,
/// with `__a` / `__b` for a scenario with `order: both` and no suffix
/// otherwise; the scenario exists and lists ios; and every scenario that
/// lists ios has its test(s). A name that contains an id but breaks the rule
/// (testVOTE_001_x, test_VOTE001_x, test_VOTE_001_X) is reported instead of
/// silently not counting, because plan-check would not count it either.
public enum ScenarioNames {
  private static let function = try! NSRegularExpression(pattern: #"^\s*(?:@\w+\s+)*func\s+(test\w*)\s*\("#)
  private static let valid = try! NSRegularExpression(
    pattern: #"^test_([A-Z]{2,6})_(\d{3})_[a-z][A-Za-z0-9]*?(?:__(a|b))?(?:__([a-z][a-z0-9]*(?:_[a-z0-9]+)+))?$"#)
  private static let looksLikeId = try! NSRegularExpression(pattern: #"[A-Z]{2,6}_?\d{3}"#)

  private static func groups(_ regex: NSRegularExpression, _ text: String) -> [String?]? {
    guard let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
    return (0..<match.numberOfRanges).map { i in Range(match.range(at: i), in: text).map { String(text[$0]) } }
  }

  /// The test functions in [text]: (line number, name).
  private static func tests(in text: String) -> [(line: Int, name: String)] {
    text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).enumerated().compactMap {
      index, line in
      groups(function, String(line))?[1].map { (index + 1, $0) }
    }
  }

  /// Problems in [files] (path to source text), given every scenario.
  public static func check(files: [String: String], scenarios: [String: ScenarioInfo]) -> [String] {
    var problems: [String] = []
    var found: [String: Set<String>] = [:]  // id -> variants seen ("" for none)
    var names: [String: Set<String>] = [:]  // id -> every test name (for the parity twins)
    for (path, text) in files.sorted(by: { $0.key < $1.key }) {
      for (line, name) in tests(in: text) {
        let location = "\(path):\(line) \(name)"
        guard let parts = groups(valid, name), let feature = parts[1], let number = parts[2] else {
          if groups(looksLikeId, name) != nil {
            problems.append("\(location): looks like a scenario test but is not test_<ID>_<camelCase>[__a|__b]")
          }
          continue
        }
        let id = "\(feature)-\(number)"
        let variant = parts[3] ?? ""
        let parity = parts[4]
        guard let scenario = scenarios[id] else {
          problems.append("\(location): \(id) is not in test-plan/scenarios")
          continue
        }
        guard scenario.platforms.contains("ios") else {
          problems.append("\(location): \(id) does not list ios")
          continue
        }
        if scenario.orderBoth && variant.isEmpty {
          problems.append("\(location): \(id) is order: both, so the name ends in __a or __b")
        } else if !scenario.orderBoth && !variant.isEmpty {
          problems.append("\(location): \(id) is not order: both, so no __a/__b suffix")
        }
        names[id, default: []].insert(name)
        if let parity {
          // A parity run (FORMAT.md): counts with its default test, not as one of its own.
          if !scenario.parityFlags.contains(where: { $0.replacingOccurrences(of: ".", with: "_") == parity }) {
            let flag = parity.replacingOccurrences(of: "_", with: ".")
            problems.append("\(location): \(id) does not run \(flag) on ios (parity_flags, parity_platforms)")
          }
          continue
        }
        found[id, default: []].insert(variant)
      }
    }
    for (id, scenario) in scenarios.sorted(by: { $0.key < $1.key }) where scenario.platforms.contains("ios") {
      let seen = found[id] ?? []
      if scenario.orderBoth {
        for variant in ["a", "b"] where !seen.contains(variant) {
          problems.append("\(id) lists ios and is order: both, but has no __\(variant) test")
        }
      } else if seen.isEmpty {
        problems.append("\(id) lists ios but has no test")
      }
      guard scenario.parityRequired else { continue }
      let all = names[id] ?? []
      for flag in scenario.parityFlags {
        let suffix = "__" + flag.replacingOccurrences(of: ".", with: "_")
        for base in all.sorted() where !base.hasSuffix(suffix) && !all.contains(base + suffix) {
          problems.append("\(id) runs \(flag) on ios, but \(base) has no twin \(base + suffix)")
        }
      }
    }
    return problems
  }

  /// How many functions in [files] are scenario tests (for the OK line).
  public static func count(files: [String: String]) -> Int {
    files.values.reduce(0) { sum, text in sum + tests(in: text).filter { groups(valid, $0.name) != nil }.count }
  }

  /// Reads `id`, `platforms: [..]` and whether any step has `order: both` from each scenario YAML.
  public static func readScenarios(dir: URL) throws -> [String: ScenarioInfo] {
    let id = try! NSRegularExpression(pattern: #"(?m)^id:\s*(\S+)"#)
    let platforms = try! NSRegularExpression(pattern: #"(?m)^platforms:\s*\[([^\]]*)\]"#)
    let orderBoth = try! NSRegularExpression(pattern: #"(?m)^\s*order:\s*both\b"#)
    let parityFlags = try! NSRegularExpression(pattern: #"(?m)^parity_flags:\s*\[([^\]]*)\]"#)
    let parityPlatforms = try! NSRegularExpression(pattern: #"(?m)^parity_platforms:\s*\[([^\]]*)\]"#)
    func listField(_ regex: NSRegularExpression, _ text: String) -> [String] {
      (groups(regex, text)?[1] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty }
    }
    var result: [String: ScenarioInfo] = [:]
    for file in try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
    where file.pathExtension == "yaml" {
      let text = try String(contentsOf: file, encoding: .utf8)
      let name = groups(id, text)?[1] ?? file.deletingPathExtension().lastPathComponent
      let list = (groups(platforms, text)?[1] ?? "").split(separator: ",").map {
        $0.trimmingCharacters(in: .whitespaces)
      }
      let flags = listField(parityFlags, text)
      let parityOn: [String]? = groups(parityPlatforms, text) == nil ? nil : listField(parityPlatforms, text)
      result[name] = ScenarioInfo(
        platforms: list.filter { !$0.isEmpty }, orderBoth: groups(orderBoth, text) != nil,
        parityFlags: (parityOn?.contains("ios") ?? true) ? flags : [],
        parityRequired: parityOn?.contains("ios") ?? false)
    }
    return result
  }
}

/// CLAUDE.md rule 4 for the UI tests: no sleep(, usleep(, nanosleep(,
/// Thread.sleep, Task.sleep or asyncAfter (a delayed block is a sleep in
/// disguise). Waits are XCTest expectations and waitForExistence with a bound
/// that only limits a hang. Text after `//` is ignored.
public enum NoFixedSleeps {
  private static let banned: [(NSRegularExpression, String)] = [
    (try! NSRegularExpression(pattern: #"(?<![\w.])sleep\s*\("#), "sleep("),
    (try! NSRegularExpression(pattern: #"\busleep\s*\("#), "usleep("),
    (try! NSRegularExpression(pattern: #"\bnanosleep\s*\("#), "nanosleep("),
    (try! NSRegularExpression(pattern: #"\bThread\.sleep\b"#), "Thread.sleep"),
    (try! NSRegularExpression(pattern: #"\bTask\.sleep\b"#), "Task.sleep"),
    (try! NSRegularExpression(pattern: #"\basyncAfter\b"#), "asyncAfter"),
  ]

  public static func check(files: [String: String]) -> [String] {
    files.sorted(by: { $0.key < $1.key }).flatMap { path, text in
      text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).enumerated().flatMap {
        index, raw -> [String] in
        let line = raw.components(separatedBy: "//").first ?? ""
        return banned.filter { regex, _ in
          regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil
        }.map { "\(path):\(index + 1) \($0.1)" }
      }
    }
  }
}

/// The UI tests find elements by identifier only. XCUITest's
/// matching(identifier:) and query subscripts (app.buttons["x"],
/// descendants(matching:)["x"]) also match an element's label: on the first CI
/// run, matching(identifier: "poll-dismiss") found the 1 pt testhook-focus
/// element, whose label was "poll-dismiss", and FOCUS-001 tapped that instead
/// of the button. Use matching(NSPredicate(format: "identifier == %@", id)).
/// Text after `//` is ignored.
public enum ElementQueries {
  private static let queryTypes =
    "buttons|staticTexts|otherElements|cells|scrollViews|switches|textFields|secureTextFields|images|links|tables"
    + "|collectionViews|windows|alerts|navigationBars|tabBars|sheets"
  private static let banned: [(NSRegularExpression, String)] = [
    (try! NSRegularExpression(pattern: #"\bmatching\s*\(\s*identifier\s*:"#), "matching(identifier:)"),
    (try! NSRegularExpression(pattern: #"\b(?:"# + queryTypes + #")\s*\["#), "a query subscript"),
    (
      try! NSRegularExpression(pattern: #"\b(?:descendants|children)\s*\(\s*matching\s*:[^)]*\)\s*\["#),
      "a query subscript"
    ),
  ]

  public static func check(files: [String: String]) -> [String] {
    files.sorted(by: { $0.key < $1.key }).flatMap { path, text in
      text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).enumerated().compactMap {
        index, raw -> String? in
        let line = raw.components(separatedBy: "//").first ?? ""
        let found = banned.first { regex, _ in
          regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil
        }
        return found.map { "\(path):\(index + 1) \($0.1)" }
      }
    }
  }
}

/// The command line (`matchday-source-rules`, `npm run ios:ui:check`).
public enum SourceRules {
  /// Every .swift file under [dir], by path relative to it.
  static func sources(_ dir: URL) -> [String: String] {
    guard let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil) else { return [:] }
    var files: [String: String] = [:]
    let base = dir.standardizedFileURL.path
    for case let url as URL in walker where url.pathExtension == "swift" {
      let path = url.standardizedFileURL.path
      let relative = path.hasPrefix(base + "/") ? String(path.dropFirst(base.count + 1)) : url.lastPathComponent
      files[relative] = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    }
    return files
  }

  /// `names <UI test sources> <scenarios dir>`, `sleeps <dir>...` or `queries <dir>...`. Returns the exit code.
  public static func run(_ args: [String], print: (String) -> Void) -> Int32 {
    switch args.first {
    case "names" where args.count == 3:
      let files = sources(URL(fileURLWithPath: args[1]))
      let scenarios: [String: ScenarioInfo]
      do {
        scenarios = try ScenarioNames.readScenarios(dir: URL(fileURLWithPath: args[2]))
      } catch {
        print("scenario-names: cannot read \(args[2]): \(error)")
        return 1
      }
      let problems = ScenarioNames.check(files: files, scenarios: scenarios)
      for problem in problems { print("scenario-names: \(problem)") }
      if problems.isEmpty { print("scenario-names: OK (\(ScenarioNames.count(files: files)) scenario tests)") }
      return problems.isEmpty ? 0 : 1
    case "sleeps" where args.count > 1:
      var files: [String: String] = [:]
      for dir in args.dropFirst() { files.merge(sources(URL(fileURLWithPath: dir))) { $1 } }
      if files.isEmpty {
        print("no-fixed-sleeps: no Swift files found (wrong folder?)")
        return 1
      }
      let problems = NoFixedSleeps.check(files: files)
      for problem in problems { print("no-fixed-sleeps: \(problem) (CLAUDE.md rule 4: wait on a condition)") }
      if problems.isEmpty { print("no-fixed-sleeps: OK (\(files.count) files)") }
      return problems.isEmpty ? 0 : 1
    case "queries" where args.count > 1:
      var files: [String: String] = [:]
      for dir in args.dropFirst() { files.merge(sources(URL(fileURLWithPath: dir))) { $1 } }
      if files.isEmpty {
        print("element-queries: no Swift files found (wrong folder?)")
        return 1
      }
      let problems = ElementQueries.check(files: files)
      for problem in problems {
        print("element-queries: \(problem) (it also matches labels: find elements with the identifier predicate)")
      }
      if problems.isEmpty { print("element-queries: OK (\(files.count) files)") }
      return problems.isEmpty ? 0 : 1
    default:
      print("usage: names <UI test sources> <scenarios dir> | sleeps <dir>... | queries <dir>...")
      return 2
    }
  }
}
