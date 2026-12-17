import Foundation

/// How the UI tests wait on a condition (MatchdayUITestCase.waitUntil): check
/// it once, and only if it does not hold yet, poll it (an
/// XCTNSPredicateExpectation, which evaluates about once a second) with the
/// bound, which only limits a hang. No fixed delay, no retry: one check, at
/// most one poll. Foundation only, so the logic is tested on Linux.
public enum ConditionWait {
  public enum Outcome: Equatable, Sendable {
    /// It already held: no polling at all.
    case heldAtOnce
    /// It came to hold while polling, within the bound.
    case heldWhilePolling
    /// It did not hold within the bound.
    case timedOut

    public var held: Bool { self != .timedOut }
  }

  /// [poll] waits at most its argument (seconds) for [condition] and says
  /// whether it held; it is called only if the first check fails.
  public static func run(bound: TimeInterval, condition: () -> Bool, poll: (TimeInterval) -> Bool) -> Outcome {
    if condition() { return .heldAtOnce }
    return poll(bound) ? .heldWhilePolling : .timedOut
  }
}
