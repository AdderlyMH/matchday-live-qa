import XCTest

@testable import MatchdayTestKit

/// The UI tests' waits: XCTNSPredicateExpectation evaluates its predicate
/// about once a second, so on the first iOS CI run every wait took at least
/// about 1.1 s, even for a condition that already held. ConditionWait checks
/// once first; only if that fails does it start polling, with the same bound.
final class ConditionWaitTests: XCTestCase {
  func test_aConditionThatAlreadyHoldsReturnsAtOnceWithoutPolling() {
    var checks = 0
    var polls: [TimeInterval] = []
    let outcome = ConditionWait.run(
      bound: 20,
      condition: {
        checks += 1
        return true
      },
      poll: { bound in
        polls.append(bound)
        return true
      })
    XCTAssertEqual(outcome, .heldAtOnce)
    XCTAssertEqual(checks, 1)
    XCTAssertEqual(polls, [])
  }

  func test_aConditionThatDoesNotHoldYetIsPolledOnceWithTheSameBound() {
    var polls: [TimeInterval] = []
    let outcome = ConditionWait.run(
      bound: 30, condition: { false },
      poll: { bound in
        polls.append(bound)
        return true
      })
    XCTAssertEqual(outcome, .heldWhilePolling)
    XCTAssertEqual(polls, [30], "one poll, the same bound: no retry, no shorter bound")
  }

  func test_aConditionThatNeverHoldsWithinTheBoundTimesOut() {
    var polls = 0
    let outcome = ConditionWait.run(
      bound: 20, condition: { false },
      poll: { _ in
        polls += 1
        return false
      })
    XCTAssertEqual(outcome, .timedOut)
    XCTAssertEqual(polls, 1)
    XCTAssertFalse(outcome.held)
    XCTAssertTrue(ConditionWait.Outcome.heldAtOnce.held)
    XCTAssertTrue(ConditionWait.Outcome.heldWhilePolling.held)
  }
}
