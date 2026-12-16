import Foundation
import MatchdayCore
import MatchdayNet
import XCTest

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// A serial queue standing in for the core's thread (the main queue in the
/// app), with a way to ask "am I on it?".
final class TestCoreQueue: @unchecked Sendable {
  let queue = DispatchQueue(label: "org.matchday.test.core")
  private let key = DispatchSpecificKey<String>()

  init() { queue.setSpecific(key: key, value: "core") }

  var thread: QueueThread { QueueThread(queue) }

  var isCurrent: Bool { DispatchQueue.getSpecific(key: key) == "core" }
}

/// Records what a socket reported, and on which thread. Touched only on the
/// core queue (the listener runs there), read after the test waited.
final class SocketEvents: @unchecked Sendable {
  var messages: [String] = []
  var closes: [Int] = []
  var offThread = 0
  /// Fulfilled by the first close.
  let closed: XCTestExpectation

  init(closed: XCTestExpectation) { self.closed = closed }

  func close(_ code: Int) {
    closes.append(code)
    if closes.count == 1 { closed.fulfill() }
  }
}

/// A WebSocket connection the test drives by hand. Frames are answered from
/// another queue, as URLSession's delegate queue would.
final class FakeConnection: WebSocketConnection, @unchecked Sendable {
  private let lock = NSLock()
  private var pending: [@Sendable (Result<WebSocketFrame, any Error>) -> Void] = []
  private var queued: [Result<WebSocketFrame, any Error>] = []
  private(set) var started = false
  private(set) var closedByClient = false
  var serverCloseCode: Int?
  private let delivery = DispatchQueue(label: "org.matchday.test.delegate")

  func start() { lock.withLock { started = true } }

  func receive(_ handler: @escaping @Sendable (Result<WebSocketFrame, any Error>) -> Void) {
    let next: Result<WebSocketFrame, any Error>? = lock.withLock {
      if queued.isEmpty {
        pending.append(handler)
        return nil
      }
      return queued.removeFirst()
    }
    if let next { delivery.async { handler(next) } }
  }

  func close() { lock.withLock { closedByClient = true } }

  /// The server sends a frame (or the connection fails).
  func push(_ result: Result<WebSocketFrame, any Error>) {
    let handler: (@Sendable (Result<WebSocketFrame, any Error>) -> Void)? = lock.withLock {
      if pending.isEmpty {
        queued.append(result)
        return nil
      }
      return pending.removeFirst()
    }
    if let handler { delivery.async { handler(result) } }
  }

  func pushText(_ text: String) { push(.success(.text(text))) }

  /// Returns once every frame pushed so far was handed to the socket.
  func settle() { delivery.sync {} }

  func fail(serverCode: Int?) {
    lock.withLock { serverCloseCode = serverCode }
    push(.failure(TransportError("socket closed")))
  }
}

/// Canned HTTP answers for a URLSession, so the real URLSession code path runs
/// without a server. Configured per test through `StubProtocol.state`.
final class StubState: @unchecked Sendable {
  struct Answer {
    var status: Int
    var body: String
    var headers: [String: String] = [:]
  }

  private let lock = NSLock()
  private var answer: Answer?
  private var failure: URLError?
  private var seen: [URLRequest] = []

  func respond(_ answer: Answer) {
    lock.withLock {
      self.answer = answer
      failure = nil
    }
  }

  func fail(_ code: URLError.Code) {
    lock.withLock {
      failure = URLError(code)
      answer = nil
    }
  }

  var requests: [URLRequest] { lock.withLock { seen } }

  func take(_ request: URLRequest) -> Result<Answer, URLError> {
    lock.withLock {
      seen.append(request)
      if let failure { return .failure(failure) }
      return .success(answer ?? Answer(status: 500, body: "no stub"))
    }
  }

  func reset() {
    lock.withLock {
      answer = nil
      failure = nil
      seen = []
    }
  }
}

final class StubProtocol: URLProtocol {
  static let state = StubState()

  override class func canInit(with request: URLRequest) -> Bool { true }

  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    switch Self.state.take(request) {
    case .failure(let error):
      client?.urlProtocol(self, didFailWithError: error)
    case .success(let answer):
      let response = HTTPURLResponse(
        url: request.url ?? URL(fileURLWithPath: "/"),
        statusCode: answer.status,
        httpVersion: "HTTP/1.1",
        headerFields: answer.headers
      )
      if let response { client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed) }
      client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
      client?.urlProtocolDidFinishLoading(self)
    }
  }

  override func stopLoading() {}
}

/// A thread-safe counter for @Sendable closures in tests.
final class Counter: @unchecked Sendable {
  private let lock = NSLock()
  private var count = 0

  func increment() { lock.withLock { count += 1 } }

  var value: Int { lock.withLock { count } }
}
