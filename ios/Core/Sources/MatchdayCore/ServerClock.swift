/// How live-sim's clock moves: frozen between samples (tests drive it) or at 1x.
public enum ClockMode: Sendable, Equatable {
  case manual, realtime
}

/// Server (virtual) time as the client sees it (risk R-05). The device's wall
/// clock is never read: a phone whose clock is minutes off still counts a poll
/// down correctly.
///
/// - `sync`: an authoritative sample (a snapshot, GET /time). It may go
///   backwards: a new run starts again at 0.
/// - `observe`: an event's time; it only moves the clock forward.
/// - `now`: in realtime mode, the last sample plus the monotonic time elapsed
///   since; in manual mode (tests drive time with the control API) the last
///   sample, frozen.
public final class ServerClock {
  private let monotonic: MonotonicClock
  private var baseMs: Int?
  private var baseMonotonic = 0

  public private(set) var mode: ClockMode = .manual

  public init(monotonic: @escaping MonotonicClock) { self.monotonic = monotonic }

  public func sync(_ virtualMs: Int, mode: ClockMode? = nil) {
    if let mode { self.mode = mode }
    baseMs = virtualMs
    baseMonotonic = monotonic()
  }

  public func observe(_ virtualMs: Int) {
    if let current = now(), virtualMs <= current { return }
    sync(virtualMs)
  }

  public func now() -> Int? {
    guard let base = baseMs else { return nil }
    if mode == .manual { return base }
    return base + max(0, monotonic() - baseMonotonic)
  }
}

/// Time left until [closesAtMs] by the server clock, never below 0; nil if either is unknown.
public func timeLeftMs(_ closesAtMs: Int?, _ serverNowMs: Int?) -> Int? {
  guard let closesAtMs, let serverNowMs else { return nil }
  return max(0, closesAtMs - serverNowMs)
}

/// `M:SS`, whole seconds rounded up (so 0:00 shows only when the time is really up).
public func formatCountdown(_ ms: Int?) -> String {
  guard let ms else { return "--:--" }
  let totalSeconds = (ms + 999) / 1000
  return "\(totalSeconds / 60):\(twoDigits(totalSeconds % 60))"
}

func twoDigits(_ value: Int) -> String { value < 10 ? "0\(value)" : String(value) }
