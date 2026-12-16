/// Cancels something scheduled. Calling it twice, or after the work ran, does nothing.
public final class Cancel {
  private var action: (() -> Void)?

  public init(_ action: @escaping () -> Void) { self.action = action }

  public func cancel() {
    let run = action
    action = nil
    run?()
  }
}

/// Runs work later. Injected everywhere timing matters (reconnect backoff, gap
/// timeout, vote retries, batching to frames), so tests run it on virtual time
/// and never wait on real time (CLAUDE.md rule 4).
///
/// Every task runs on the scheduler's one thread (the main thread in the app),
/// so the clients, reducers and the store are never touched concurrently.
///
/// android/core's `Scheduler.launch` (suspending HTTP work) has no counterpart:
/// HTTP calls here take a completion that the transport delivers on this thread.
public protocol Scheduler: AnyObject {
  /// Runs [task] after [delayMs] ms.
  func schedule(afterMs delayMs: Int, _ task: @escaping () -> Void) -> Cancel

  /// Runs [task] before the next frame is drawn, so everything queued until then renders once.
  func frame(_ task: @escaping () -> Void) -> Cancel
}

/// A clock that never jumps, in ms (a monotonic uptime in the app). Never the wall clock (R-05).
public typealias MonotonicClock = () -> Int

public let backoffStartMs = 250
public let backoffMaxMs = 5000

/// Delay before the n-th retry in a row (0-based): 250 ms, doubling, capped at 5 s.
public func backoffDelay(_ attempt: Int) -> Int {
  if attempt >= 5 { return backoffMaxMs }
  return min(backoffStartMs << attempt, backoffMaxMs)
}
