import Foundation
import MatchdayCore
import XCTest

@testable import MatchdayNet

/// The real scheduler (android/core CoroutineScheduler's counterpart): timers
/// and frames run on the core's queue, in order, and a cancel always wins.
/// These tests wait on XCTest expectations for work the queue runs; they never
/// sleep.
final class QueueSchedulerTests: XCTestCase {
  private let core = TestCoreQueue()

  private func scheduler() -> QueueScheduler {
    QueueScheduler(queue: core.queue, frames: QueueFrames(queue: core.queue))
  }

  func test_timersRunOnTheCoreQueueInDeadlineOrderAndACancelledOneNeverRuns() {
    let scheduler = scheduler()
    let log = Log()
    let core = self.core
    let done = expectation(description: "last timer")
    core.queue.sync {
      _ = scheduler.schedule(afterMs: 30) {
        log.items.append(core.isCurrent ? "30" : "30 off-thread")
        done.fulfill()
      }
      _ = scheduler.schedule(afterMs: 0) { log.items.append("0") }
      scheduler.schedule(afterMs: 10) { log.items.append("cancelled") }.cancel()
      _ = scheduler.schedule(afterMs: 20) { log.items.append("20") }
    }
    wait(for: [done], timeout: 5)
    core.queue.sync { XCTAssertEqual(log.items, ["0", "20", "30"]) }
  }

  func test_R01_aFrameNeverRunsInsideTheCallThatAskedForItAndACancelledFrameNeverRuns() {
    let scheduler = scheduler()
    let log = Log()
    let done = expectation(description: "frame")
    core.queue.sync {
      _ = scheduler.frame {
        log.items.append("frame")
        done.fulfill()
      }
      scheduler.frame { log.items.append("cancelled frame") }.cancel()
      log.items.append("asked")
    }
    wait(for: [done], timeout: 5)
    core.queue.sync { XCTAssertEqual(log.items, ["asked", "frame"]) }
  }

  func test_R05_theMonotonicClockNeverGoesBackAndTheKeyBytesAreRandom() {
    let first = systemMonotonicMs()
    let second = systemMonotonicMs()
    XCTAssertGreaterThanOrEqual(second, first)
    var a = [UInt8](repeating: 0, count: 16)
    var b = [UInt8](repeating: 0, count: 16)
    systemRandomBytes(&a)
    systemRandomBytes(&b)
    XCTAssertNotEqual(a, b)  // 128 random bits twice: equal only by a bug
  }

  func test_aQueueThreadRunsPostedWorkOnItsQueueInOrder() {
    let log = Log()
    let core = self.core
    let done = expectation(description: "posted")
    for n in 1...5 {
      core.thread.post {
        log.items.append(core.isCurrent ? "\(n)" : "off")
        if n == 5 { done.fulfill() }
      }
    }
    wait(for: [done], timeout: 5)
    core.queue.sync { XCTAssertEqual(log.items, ["1", "2", "3", "4", "5"]) }
  }
}

/// Touched only on the core queue.
private final class Log: @unchecked Sendable {
  var items: [String] = []
}
