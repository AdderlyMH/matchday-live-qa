import Foundation
import MatchdayCore

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// One frame from a WebSocket.
public enum WebSocketFrame: Sendable, Equatable {
  case text(String)
  /// Binary frames are ignored (android/app does the same).
  case binary
}

/// The few things the adapter needs from a WebSocket, so its logic is tested
/// with a fake on Linux. `URLSessionWebSocketConnection` is the real one.
public protocol WebSocketConnection: AnyObject, Sendable {
  func start()
  /// Asks for the next frame; [handler] runs on the connection's own queue.
  /// A failure means the socket is gone.
  func receive(_ handler: @escaping @Sendable (Result<WebSocketFrame, any Error>) -> Void)
  /// Closes with 1000 (normal closure).
  func close()
  /// The close code the server sent, if any (nil after a drop with no close frame).
  var serverCloseCode: Int? { get }
}

/// What the core hears when a socket ends: the server's close code (4001 for
/// a new run, ADR 0010), or 1006 for a socket that dropped without one, so the
/// core reconnects with backoff.
public func socketCloseCode(serverCode: Int?) -> Int {
  guard let code = serverCode, (1000...4999).contains(code) else { return 1006 }
  return code
}

/// WebSockets for the core (android/app OkHttpLiveTransport): text frames go
/// to the listener on the core thread in arrival order, binary frames are
/// ignored, and the end of the socket is reported once.
public final class URLSessionLiveTransport: LiveTransport {
  private let thread: any CoreThread
  private let connect: @Sendable (URL) -> any WebSocketConnection

  /// [connect] makes a connection for a URL (a fake in tests).
  public init(thread: any CoreThread, connect: @escaping @Sendable (URL) -> any WebSocketConnection) {
    self.thread = thread
    self.connect = connect
  }

  /// The real transport: URLSessionWebSocketTask in [session].
  public convenience init(session: URLSession, thread: any CoreThread) {
    self.init(thread: thread) { url in URLSessionWebSocketConnection(task: session.webSocketTask(with: url)) }
  }

  public func open(url: String, listener: SocketListener) -> any ClientSocket {
    let socket = LiveSocket(listener: CoreBound(listener), thread: thread)
    guard let target = URL(string: url), let scheme = target.scheme?.lowercased(), scheme == "ws" || scheme == "wss"
    else {
      socket.finish(code: 1006)
      return socket
    }
    socket.attach(connect(target))
    return socket
  }
}

/// One open socket. Its state is shared by the core thread (close) and the
/// connection's queue (frames), so it sits behind a lock.
final class LiveSocket: ClientSocket, @unchecked Sendable {
  private let listener: CoreBound<SocketListener>
  private let thread: any CoreThread
  private let lock = NSLock()
  private var connection: (any WebSocketConnection)?
  private var finished = false

  init(listener: CoreBound<SocketListener>, thread: any CoreThread) {
    self.listener = listener
    self.thread = thread
  }

  func attach(_ connection: any WebSocketConnection) {
    lock.withLock { self.connection = connection }
    connection.start()
    receiveNext(connection)
  }

  private var isFinished: Bool { lock.withLock { finished } }

  private func receiveNext(_ connection: any WebSocketConnection) {
    connection.receive { [self] result in
      switch result {
      case .success(.text(let text)):
        if isFinished { return }
        let listener = self.listener
        thread.post { listener.value.onMessage(text) }
        receiveNext(connection)
      case .success(.binary):
        receiveNext(connection)
      case .failure:
        finish(code: socketCloseCode(serverCode: connection.serverCloseCode))
      }
    }
  }

  /// Reports the end once; later frames and ends are ignored.
  func finish(code: Int) {
    let first: Bool = lock.withLock {
      if finished { return false }
      finished = true
      return true
    }
    guard first else { return }
    let listener = self.listener
    thread.post { listener.value.onClosed(code) }
  }

  /// Called by the core, on the core thread. The core has already forgotten
  /// this socket, so the 1000 it is told is ignored (android/app does the same).
  func close() {
    let current = lock.withLock { connection }
    current?.close()
    finish(code: 1000)
  }
}

/// URLSessionWebSocketTask as a `WebSocketConnection`. On Linux it compiles,
/// but the swift image's libcurl has no WebSocket support, so it fails at
/// once (reported as 1006); it is proven only on Apple platforms (ADR 0011).
final class URLSessionWebSocketConnection: WebSocketConnection, @unchecked Sendable {
  private let task: URLSessionWebSocketTask

  init(task: URLSessionWebSocketTask) { self.task = task }

  func start() { task.resume() }

  func receive(_ handler: @escaping @Sendable (Result<WebSocketFrame, any Error>) -> Void) {
    task.receive { result in
      handler(
        result.map { message in
          // Not a switch: URLSessionWebSocketTask.Message is frozen on Linux and
          // not on Apple platforms, so a switch would warn on one of them.
          if case .string(let text) = message { return .text(text) }
          return .binary
        }
      )
    }
  }

  func close() { task.cancel(with: .normalClosure, reason: nil) }

  var serverCloseCode: Int? {
    let raw = task.closeCode.rawValue
    return raw == 0 ? nil : raw
  }
}
