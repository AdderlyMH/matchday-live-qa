import Dispatch
import Foundation
import MatchdayCore

// MatchdayNet: the real adapters for MatchdayCore's protocols (phase 4B, ADR
// 0011), a port of android/app's OkHttpTransports and AppGraph wiring.
// Foundation and Dispatch only, so it builds and is unit-tested on Linux; no
// SwiftUI, UIKit or other Apple-only framework.
//
// The threading rule is the core's (ADR 0010 point 5): every call into the
// core and every callback out of it runs on ONE thread, the core thread (the
// main queue in the app). URLSession calls back on its own delegate queue, so
// every answer is posted to the core thread, in arrival order, before the core
// sees it.

/// The core's thread: a place to post work so it runs there, in order.
public protocol CoreThread: Sendable {
  func post(_ work: @escaping @Sendable () -> Void)
}

/// A serial DispatchQueue as the core thread (`.main` in the app).
public struct QueueThread: CoreThread {
  public let queue: DispatchQueue

  public init(_ queue: DispatchQueue) { self.queue = queue }

  public func post(_ work: @escaping @Sendable () -> Void) { queue.async(execute: work) }
}

/// A value that belongs to the core thread, carried through a `@Sendable`
/// closure that only ever unwraps it on that thread.
///
/// This is the one deliberate escape from Swift's checks in the package: the
/// core's callbacks are plain, non-Sendable closures (the core is
/// single-threaded by design, like android/core), and URLSession and Dispatch
/// require `@Sendable` work. It is safe because the adapters create the box on
/// the core thread and read `value` only in work posted to the core thread.
public final class CoreBound<Value>: @unchecked Sendable {
  public let value: Value

  public init(_ value: Value) { self.value = value }
}

/// Milliseconds of system uptime: monotonic, never the wall clock (R-05).
public func systemMonotonicMs() -> Int {
  Int(ProcessInfo.processInfo.systemUptime * 1000)
}

/// Fills [bytes] from the system's cryptographically secure generator (the
/// Idempotency-Key's 128 random bits, through the core's createKeyMaker).
public func systemRandomBytes(_ bytes: inout [UInt8]) {
  var generator = SystemRandomNumberGenerator()
  for index in bytes.indices { bytes[index] = UInt8.random(in: UInt8.min...UInt8.max, using: &generator) }
}
