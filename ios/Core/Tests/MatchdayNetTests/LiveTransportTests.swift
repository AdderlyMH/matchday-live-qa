import Foundation
import MatchdayCore
import XCTest

@testable import MatchdayNet

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The WebSocket adapter (android/app OkHttpLiveTransport) over a fake
/// connection: text frames in arrival order on the core's thread, binary
/// frames ignored, the server's close code passed on (4001 included), an
/// abnormal end reported as 1006 so the core reconnects, and nothing after
/// the client closed.
final class LiveTransportTests: XCTestCase {
  private let core = TestCoreQueue()

  /// Opens a socket from the core queue over [connection] and returns what it reports.
  private func open(
    _ url: String = "ws://sim.test:4000/live",
    connection: FakeConnection
  ) -> (socket: any ClientSocket, events: SocketEvents) {
    let events = SocketEvents(closed: expectation(description: "closed"))
    let core = self.core
    let transport = URLSessionLiveTransport(thread: core.thread) { _ in connection }
    let socket = core.queue.sync {
      transport.open(
        url: url,
        listener: SocketListener(
          onMessage: { text in
            if !core.isCurrent { events.offThread += 1 }
            events.messages.append(text)
          },
          onClosed: { code in
            if !core.isCurrent { events.offThread += 1 }
            events.close(code)
          }
        )
      )
    }
    return (socket, events)
  }

  /// Waits until everything the adapter posted so far has run on the core queue.
  private func drain() {
    let done = expectation(description: "core queue drained")
    let queue = core.queue
    // Twice: a frame handled on the delegate queue posts to the core queue.
    queue.async { queue.async { done.fulfill() } }
    wait(for: [done], timeout: 5)
  }

  /// Waits until the adapter reported a close.
  private func waitForClose(_ events: SocketEvents) {
    wait(for: [events.closed], timeout: 5)
  }

  func test_R01_R04_textFramesReachTheCoreThreadInArrivalOrder() {
    let connection = FakeConnection()
    let (_, events) = open(connection: connection)
    XCTAssertTrue(connection.started)
    for n in 1...20 { connection.pushText("m\(n)") }
    connection.push(.success(.binary))
    connection.pushText("after-binary")
    connection.fail(serverCode: 1000)
    waitForClose(events)
    core.queue.sync {
      XCTAssertEqual(events.messages, (1...20).map { "m\($0)" } + ["after-binary"])
      XCTAssertEqual(events.offThread, 0)
    }
  }

  func test_R02_close4001FromTheServerIsPassedOnSoTheCoreStartsAFreshRun() {
    let connection = FakeConnection()
    let (_, events) = open(connection: connection)
    connection.fail(serverCode: LiveClient.closeNewRun)
    waitForClose(events)
    core.queue.sync { XCTAssertEqual(events.closes, [4001]) }
  }

  func test_R03_aDropWithNoCloseFrameIsReportedAs1006SoTheCoreReconnects() {
    let connection = FakeConnection()
    let (_, events) = open(connection: connection)
    connection.pushText("hello")
    connection.fail(serverCode: nil)
    waitForClose(events)
    core.queue.sync {
      XCTAssertEqual(events.messages, ["hello"])
      XCTAssertEqual(events.closes, [1006])
    }
  }

  func test_closeByTheClientClosesTheConnectionReports1000OnceAndDropsLaterFrames() {
    let connection = FakeConnection()
    let (socket, events) = open(connection: connection)
    core.queue.sync { socket.close() }
    XCTAssertTrue(connection.closedByClient)
    connection.pushText("late")
    connection.fail(serverCode: 1001)
    core.queue.sync { socket.close() }  // twice: still one close
    waitForClose(events)
    connection.settle()  // the late frame was handed to the socket
    drain()  // and anything it posted has run
    core.queue.sync {
      XCTAssertEqual(events.messages, [])
      XCTAssertEqual(events.closes, [1000])
    }
  }

  func test_anInvalidUrlReports1006WithoutAConnection() {
    let made = Counter()
    let events = SocketEvents(closed: expectation(description: "closed"))
    let core = self.core
    let transport = URLSessionLiveTransport(thread: core.thread) { _ in
      made.increment()
      return FakeConnection()
    }
    core.queue.sync {
      _ = transport.open(
        url: "::not a url",
        listener: SocketListener(onMessage: { _ in }, onClosed: { events.close($0) })
      )
    }
    waitForClose(events)
    core.queue.sync { XCTAssertEqual(events.closes, [1006]) }
    XCTAssertEqual(made.value, 0)
  }

  func test_closeCodeMapping_aServerCodeIsKept_noCodeIs1006() {
    XCTAssertEqual(socketCloseCode(serverCode: nil), 1006)
    XCTAssertEqual(socketCloseCode(serverCode: 0), 1006)
    XCTAssertEqual(socketCloseCode(serverCode: 4001), 4001)
    XCTAssertEqual(socketCloseCode(serverCode: 1000), 1000)
    XCTAssertEqual(socketCloseCode(serverCode: 1011), 1011)
    XCTAssertEqual(socketCloseCode(serverCode: 999), 1006)
    XCTAssertEqual(socketCloseCode(serverCode: 5000), 1006)
  }

  /// The real URLSessionWebSocketTask adapter, with no server listening. On
  /// Linux the swift image's libcurl has no WebSocket support, so the task fails
  /// at once; on Apple platforms the connection is refused. Either way the core
  /// must hear a 1006 so it reconnects with backoff.
  func test_R03_theRealUrlSessionSocketReportsAConnectionThatCannotBeMadeAs1006() {
    let events = SocketEvents(closed: expectation(description: "closed"))
    let core = self.core
    let transport = URLSessionLiveTransport(session: makeSession(), thread: core.thread)
    core.queue.sync {
      _ = transport.open(
        url: "ws://127.0.0.1:9/live",
        listener: SocketListener(onMessage: { events.messages.append($0) }, onClosed: { events.close($0) })
      )
    }
    waitForClose(events)
    core.queue.sync {
      XCTAssertEqual(events.closes, [1006])
      XCTAssertEqual(events.messages, [])
    }
  }
}
