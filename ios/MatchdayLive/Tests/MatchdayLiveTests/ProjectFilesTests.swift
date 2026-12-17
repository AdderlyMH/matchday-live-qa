import Foundation
import XCTest

@testable import MatchdayLive

/// The app's committed files, checked like android's CleartextConfigTest:
/// cleartext HTTP is allowed only in the debug Info.plist, only for local
/// networking, never arbitrary loads; and no test or app source sleeps.
final class ProjectFilesTests: XCTestCase {
  #if os(Linux)
    /// ios/MatchdayLive, from this file's path (ios/MatchdayLive/Tests/MatchdayLiveTests/…).
    private let appDir = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    private func plist(_ name: String) throws -> [String: Any] {
      let data = try Data(contentsOf: appDir.appendingPathComponent(name))
      return try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
    }

    func test_cleartextIsOnlyForLocalNetworkingAndOnlyInTheDebugInfoPlist() throws {
      let release = try plist("Info.plist")
      let debug = try plist("Info-Debug.plist")
      XCTAssertNil(release["NSAppTransportSecurity"], "release allows no cleartext")
      let ats = try XCTUnwrap(debug["NSAppTransportSecurity"] as? [String: Any])
      XCTAssertEqual(Set(ats.keys), ["NSAllowsLocalNetworking"])
      XCTAssertEqual(ats["NSAllowsLocalNetworking"] as? Bool, true)
      // Otherwise the two are the same file.
      var rest = debug
      rest["NSAppTransportSecurity"] = nil
      XCTAssertEqual(NSDictionary(dictionary: rest), NSDictionary(dictionary: release))
    }

    func test_theAppIsPortraitOnlyAndHasALaunchScreen() throws {
      let release = try plist("Info.plist")
      XCTAssertEqual(release["UISupportedInterfaceOrientations"] as? [String], ["UIInterfaceOrientationPortrait"])
      XCTAssertNotNil(release["UILaunchScreen"])
    }

    func test_noAppSourceOrTestSleepsOrStartsARealTimer() throws {
      let banned = try NSRegularExpression(
        pattern: #"\b(u?sleep|nanosleep)\s*\(|Thread\.sleep|Task\.sleep|asyncAfter|Timer\.|waitForTimeout"#
      )
      let me = URL(fileURLWithPath: #filePath).lastPathComponent
      var offenders: [String] = []
      var scanned = 0
      for folder in ["Sources", "Tests"] {
        let walker = FileManager.default.enumerator(
          at: appDir.appendingPathComponent(folder), includingPropertiesForKeys: nil)
        for case let url as URL in walker?.allObjects ?? []
        where url.pathExtension == "swift" && url.lastPathComponent != me {
          scanned += 1
          let text = try String(contentsOf: url, encoding: .utf8)
          if banned.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil {
            offenders.append(url.lastPathComponent)
          }
        }
      }
      XCTAssertGreaterThan(scanned, 10)
      XCTAssertEqual(offenders, [])
    }

    /// R-11, the first iOS CI run's audit: every poll text was "Dynamic Type
    /// partially unsupported" while the same text styles elsewhere were not.
    /// ViewThatFits built the panel twice (as is, and again inside a
    /// ScrollView) and showed the second at large sizes, so the audited
    /// elements were replaced. The panel is built once, in one ScrollView.
    /// The third iOS CI run: every audit issue came with no element ("Text of
    /// this element", no id, no label), where the first run, before the
    /// accessibility-size layout, named them. The views chose between two
    /// view trees by text size (`switch layout.…`, `if` modifiers), so each
    /// size change the audit makes rebuilt every element with a new identity.
    /// Text size now only changes parameters (AnyLayout, fixedSize's flags,
    /// frame sizes), never the structure.
    func test_R11_textSizeChangesParametersNeverTheViewStructure() throws {
      let app = appDir.appendingPathComponent("Sources/App")
      let banned = try NSRegularExpression(
        pattern: #"switch\s+layout\.|if\s+layout\.|\bif\s+(wraps|fills)\b|wrapsWhen|fillsViewportWhen"#)
      var offenders: [String] = []
      for case let url as URL in FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil)?.allObjects
        ?? [] where url.pathExtension == "swift"
      {
        let lines = try String(contentsOf: url, encoding: .utf8).split(
          separator: "\n", omittingEmptySubsequences: false)
        for (index, line) in lines.enumerated() {
          let code = String(line.split(separator: "//", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
          if banned.firstMatch(in: code, range: NSRange(code.startIndex..., in: code)) != nil {
            offenders.append("\(url.lastPathComponent):\(index + 1)")
          }
        }
      }
      XCTAssertEqual(offenders, [])
    }

    func test_R11_thePollPanelIsBuiltOnceInsideOneScrollViewWithNoViewThatFits() throws {
      let app = appDir.appendingPathComponent("Sources/App")
      var panels = 0
      var viewThatFits: [String] = []
      for case let url as URL in FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil)?.allObjects
        ?? [] where url.pathExtension == "swift"
      {
        let text = try String(contentsOf: url, encoding: .utf8)
        panels += text.components(separatedBy: "PollPanelView(poll:").count - 1
        if text.contains("ViewThatFits") { viewThatFits.append(url.lastPathComponent) }
      }
      XCTAssertEqual(panels, 1, "PollPanelView is built in exactly one place")
      XCTAssertEqual(viewThatFits, [])
    }
  #else
    /// In the app (simulator, Debug): the Info.plist the app runs with is the debug one.
    func test_theDebugAppAllowsOnlyLocalNetworkingCleartext() throws {
      let ats = try XCTUnwrap(Bundle.main.object(forInfoDictionaryKey: "NSAppTransportSecurity") as? [String: Any])
      XCTAssertEqual(ats["NSAllowsLocalNetworking"] as? Bool, true)
      XCTAssertNil(ats["NSAllowsArbitraryLoads"])
    }
  #endif
}
