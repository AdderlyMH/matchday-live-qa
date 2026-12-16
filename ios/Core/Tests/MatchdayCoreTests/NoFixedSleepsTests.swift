import Foundation
import XCTest

/// CLAUDE.md rule 4 for this package (the Swift side of android's
/// `verifyNoFixedSleeps`): no MatchdayCore source and no test file of the
/// package (MatchdayCore, MatchdayNet and the integration tests) sleeps, waits
/// on a real timer or delays work on a real queue. Core time moves only
/// through the `Scheduler` protocol, which the tests drive by hand
/// (`VirtualTime`); the network tests wait on XCTest expectations. MatchdayNet's
/// own sources are not scanned: its QueueScheduler is the real timer.
final class NoFixedSleepsTests: XCTestCase {
  func test_noFileSleepsOrStartsARealTimer() throws {
    let banned = try NSRegularExpression(
      pattern:
        #"\b(u?sleep|nanosleep)\s*\(|Thread\.sleep|Task\.sleep|asyncAfter|Timer\.|RunLoop|DispatchSourceTimer|waitForTimeout"#
    )
    let me = URL(fileURLWithPath: #filePath).lastPathComponent
    let allTests = SourceFiles.packageDir.appendingPathComponent("Tests")
    let files =
      try SourceFiles.swiftFiles(in: SourceFiles.mainSources)
      + SourceFiles.swiftFiles(in: allTests).filter { $0.lastPathComponent != me }
    XCTAssertGreaterThan(files.count, 10, "sources not found")
    var offenders: [String] = []
    for url in files {
      let text = try String(contentsOf: url, encoding: .utf8)
      for (index, line) in text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).enumerated() {
        let line = String(line)
        if banned.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) != nil {
          offenders.append("\(url.lastPathComponent):\(index + 1)")
        }
      }
    }
    XCTAssertEqual(offenders, [])
  }
}
