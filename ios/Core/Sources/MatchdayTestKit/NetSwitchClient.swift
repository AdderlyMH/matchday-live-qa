import Foundation

/// One proxy of net-switch (GET /state).
public struct ProxyState: Sendable, Equatable {
  public let name: String
  public let up: Bool
  public let open: Int
  public let accepted: Int
  public let refused: Int

  public init(name: String, up: Bool, open: Int, accepted: Int, refused: Int) {
    self.name = name
    self.up = up
    self.open = open
    self.accepted = accepted
    self.refused = refused
  }
}

/// Cuts and restores the member's network through the net-switch control
/// server (tools/net-switch; from the iOS simulator at
/// http://127.0.0.1:5900, the Mac's own loopback). DOWN destroys every open
/// connection through the live-sim and vote-service proxies and refuses new
/// ones; UP lets them through again. A port of android/testkit NetSwitchClient.kt.
public final class NetSwitchClient: Sendable {
  private let controlUrl: String
  private let http: HttpCaller

  public init(
    controlUrl: String,
    send: @escaping HttpSend = Http.urlSession(),
    log: @escaping @Sendable (ControlCall) -> Void = { _ in }
  ) {
    self.controlUrl = controlUrl
    http = HttpCaller(send: send, log: log)
  }

  @discardableResult
  public func down() throws -> [ProxyState] { try call("POST", "/down") }

  @discardableResult
  public func up() throws -> [ProxyState] { try call("POST", "/up") }

  public func state() throws -> [ProxyState] { try call("GET", "/state") }

  private func call(_ method: String, _ path: String) throws -> [ProxyState] {
    try JsonObject.array(try http.call(method, controlUrl + path), from: "net-switch \(path)").map {
      ProxyState(
        name: try $0.string("name"),
        up: try $0.bool("up"),
        open: try $0.int("open"),
        accepted: try $0.int("accepted"),
        refused: try $0.int("refused")
      )
    }
  }
}

/// Tracks live-sim's virtual time for one session: scenario steps say "at
/// t+N ms" (absolute), while POST /control/advance takes a delta.
public struct VirtualTimeline: Sendable {
  public private(set) var now: Int

  public init(startMs: Int = 0) { now = startMs }

  /// The delta to advance to [atMs]; time never goes back.
  public mutating func deltaTo(_ atMs: Int) throws -> Int {
    guard atMs >= now else {
      throw StackError("cannot advance to t+\(atMs)ms: the virtual clock is already at t+\(now)ms")
    }
    let delta = atMs - now
    now = atMs
    return delta
  }
}

/// One line per harness step, with the time since the session started
/// (android StepLog): clock advances, network switches, waits and how long
/// they took. Printed as it goes (it shows in the xcodebuild log) and kept
/// for the failure attachment.
public final class StepLog: @unchecked Sendable {
  private let lock = NSLock()
  private var lines: [String] = []
  private var startedAt: Double
  private let clock: @Sendable () -> Double
  private let print: @Sendable (String) -> Void

  /// [clock] is seconds on a monotonic clock; [print] where each line goes as it is logged.
  public init(
    clock: @escaping @Sendable () -> Double = { ProcessInfo.processInfo.systemUptime },
    print: @escaping @Sendable (String) -> Void = { Swift.print($0) }
  ) {
    self.clock = clock
    self.print = print
    startedAt = clock()
  }

  /// Starts a new session: the time counts from now, earlier lines are dropped.
  public func reset(_ what: String) {
    lock.withLock {
      startedAt = clock()
      lines.removeAll()
    }
    log("---- \(what)")
  }

  public func log(_ message: String) {
    let line: String = lock.withLock {
      let line = "+\(Int(((clock() - startedAt) * 1000).rounded()))ms \(message)"
      lines.append(line)
      return line
    }
    print("MatchdayE2E \(line)")
  }

  /// Runs [block] and logs how long it took (also when it throws).
  public func timed<T>(_ what: String, _ block: () throws -> T) rethrows -> T {
    let from = clock()
    defer { log("\(what) (\(Int(((clock() - from) * 1000).rounded())) ms)") }
    return try block()
  }

  public var text: String { lock.withLock { lines.joined(separator: "\n") } }
}
