import Foundation
import XCTest

@testable import MatchdayCore

/// The app's ElementIds must match test-plan/element-ids.md, the source of
/// truth for shared element ids (`accessibilityIdentifier` on iOS), so the two
/// cannot drift: every id the table lists for ios (`all`, or a platforms cell
/// that names `ios`) is in ElementIds with the same text, and ElementIds has
/// no id the table does not list for ios. The table is read from the checkout:
/// no network.
final class ElementIdsTests: XCTestCase {
  private func table() throws -> [(id: String, platforms: String)] {
    let path = SourceFiles.repoRoot.appendingPathComponent("test-plan/element-ids.md")
    let text = try String(contentsOf: path, encoding: .utf8)
    let row = try NSRegularExpression(pattern: #"^\|\s*`([^`]+)`\s*\|.*\|\s*([^|]+?)\s*\|\s*$"#)
    return text.split(whereSeparator: \.isNewline).compactMap { sub in
      let line = String(sub).trimmingCharacters(in: .whitespacesAndNewlines)
      guard let match = row.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
        let id = Range(match.range(at: 1), in: line),
        let platforms = Range(match.range(at: 2), in: line)
      else { return nil }
      return (String(line[id]), String(line[platforms]))
    }
  }

  private func forIos(_ platforms: String) -> Bool {
    platforms == "all" || platforms.range(of: #"\bios\b"#, options: .regularExpression) != nil
  }

  func test_theTableIsFoundAndRead() throws {
    let rows = try table()
    XCTAssertGreaterThanOrEqual(rows.count, 20, "expected the element id table, got \(rows)")
    XCTAssertTrue(rows.contains { $0.id == "app-root" && $0.platforms == "all" })
  }

  func test_R11_elementIdsHasExactlyTheIdsTheSharedTableListsForIosWithTheSameText() throws {
    let expected = Set(try table().filter { forIos($0.platforms) }.map(\.id))
    XCTAssertEqual(ElementIds.all, expected)
  }

  func test_keyedIdsFillInTheKeyAfterADoubleHyphen() {
    XCTAssertEqual(ElementIds.feedItem("evt-0002"), "feed-item--evt-0002")
    XCTAssertEqual(ElementIds.pollOption("option-b"), "poll-option--option-b")
    XCTAssertEqual(ElementIds.pollCount("option-b"), "poll-count--option-b")
  }
}
