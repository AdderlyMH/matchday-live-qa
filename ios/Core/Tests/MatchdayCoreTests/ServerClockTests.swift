import Foundation
import XCTest

@testable import MatchdayCore

/// Port of android/core ServerClockTest (R-05).
final class ServerClockTests: XCTestCase {
  private var mono = 1_000_000  // the device's monotonic clock: any origin
  private lazy var clock = ServerClock(monotonic: { [unowned self] in mono })

  func test_knowsNoTimeBeforeTheFirstSample() {
    XCTAssertNil(clock.now())
  }

  func test_R05_manualModeIsFrozenAtTheLastServerTimeWhateverTheDeviceClockDoes() {
    clock.sync(12_000, mode: .manual)
    mono += 60_000
    XCTAssertEqual(clock.now(), 12_000)
    XCTAssertEqual(clock.mode, .manual)
  }

  func test_R05_realtimeModeAddsTheMonotonicTimeElapsedSinceTheLastSample() {
    clock.sync(12_000, mode: .realtime)
    mono += 1500
    XCTAssertEqual(clock.now(), 13_500)
    clock.sync(14_000)  // a new sample keeps the mode and rebases
    mono += 250
    XCTAssertEqual(clock.now(), 14_250)
    mono -= 10_000  // a monotonic clock that went back never moves server time back
    XCTAssertEqual(clock.now(), 14_000)
  }

  func test_R05_theDeviceWallClockIsNeverReadByAnySourceFile() throws {
    let files = try SourceFiles.swiftFiles(in: SourceFiles.mainSources)
    XCTAssertGreaterThan(files.count, 5, "main sources not found in \(SourceFiles.mainSources.path)")
    // Foundation's wall-clock APIs. ServerClock gets time only from the injected MonotonicClock.
    let wallClock = try NSRegularExpression(
      pattern: [
        "Date\\(", "Date\\.now", "CFAbsoluteTimeGetCurrent", "gettimeofday", "DispatchWallTime",
        "timeIntervalSince1970",
      ]
      .joined(separator: "|")
    )
    let offenders = try files.filter { url in
      let text = try String(contentsOf: url, encoding: .utf8)
      return wallClock.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }.map(\.lastPathComponent)
    XCTAssertEqual(offenders, [])
  }

  func test_observeOnlyMovesForwardAndSyncMayGoBackForANewRun() {
    clock.observe(5000)
    XCTAssertEqual(clock.now(), 5000)
    clock.observe(4000)
    XCTAssertEqual(clock.now(), 5000)
    clock.sync(0)
    XCTAssertEqual(clock.now(), 0)
  }

  func test_timeLeftMsCountsToClosesAtByTheServerClockAndNeverGoesBelowZero() {
    XCTAssertEqual(timeLeftMs(30_000, 2_000), 28_000)
    XCTAssertEqual(timeLeftMs(30_000, 31_000), 0)
    XCTAssertNil(timeLeftMs(nil, 2_000))
    XCTAssertNil(timeLeftMs(30_000, nil))
  }

  func test_formatCountdownIsWholeSecondsRoundedUp() {
    let cases: [(Int?, String)] = [
      (30_000, "0:30"), (29_001, "0:30"), (29_000, "0:29"), (1, "0:01"), (0, "0:00"), (95_000, "1:35"), (nil, "--:--"),
    ]
    for (ms, text) in cases { XCTAssertEqual(formatCountdown(ms), text, "\(String(describing: ms))") }
  }
}

/// Where the package's files are, found from this file's path, so the tests
/// work in Docker, in CI and on a Mac alike.
enum SourceFiles {
  /// ios/Core/Tests/MatchdayCoreTests
  static let testsDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
  /// ios/Core
  static let packageDir = testsDir.deletingLastPathComponent().deletingLastPathComponent()
  static let mainSources = packageDir.appendingPathComponent("Sources/MatchdayCore")
  /// The repo root (ios/Core/../..).
  static let repoRoot = packageDir.deletingLastPathComponent().deletingLastPathComponent()

  static func swiftFiles(in dir: URL) throws -> [URL] {
    guard let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil) else { return [] }
    return walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
  }
}
