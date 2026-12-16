// The I/O the clients need, as small protocols: the app implements them with
// URLSession (phase 4B), tests with fakes they drive by hand.
//
// Threading contract: an implementation delivers every callback on the
// scheduler's thread, in the order the frames arrived (android/core Transports.kt).

/// Opens WebSockets.
public protocol LiveTransport: AnyObject {
  /// Opens a WebSocket to [url]. Text frames go to the listener; binary frames are ignored.
  func open(url: String, listener: SocketListener) -> any ClientSocket
}

/// What a socket reports. Kotlin has an interface; a pair of closures is the
/// Swift shape for the same two callbacks.
public struct SocketListener {
  public let onMessage: (String) -> Void
  /// Called once, when the socket is gone for any reason. 1006 when it dropped without a close frame.
  public let onClosed: (Int) -> Void

  public init(onMessage: @escaping (String) -> Void, onClosed: @escaping (Int) -> Void) {
    self.onMessage = onMessage
    self.onClosed = onClosed
  }
}

public protocol ClientSocket: AnyObject {
  /// Closes the socket. The client has already forgotten it, so its onClosed is ignored.
  func close()
}

/// Down until the first message of a connection arrives.
public enum ConnectionStatus: Sendable, Equatable {
  case connecting, connected, reconnecting
}

public struct HttpResponse: Sendable, Equatable {
  public var status: Int
  public var body: String?

  public init(status: Int, body: String?) {
    self.status = status
    self.body = body
  }
}

/// No answer (network error, connection reset), or an answer the caller cannot use.
public struct TransportError: Error, Equatable, CustomStringConvertible {
  public let message: String

  public init(_ message: String) { self.message = message }

  public var description: String { message }
}

public protocol HttpTransport: AnyObject {
  /// Sends one request. [completion] gets the answer whatever its status, or a
  /// failure when there is no answer (network error, connection reset). It runs
  /// on the scheduler's thread.
  func request(
    method: String,
    url: String,
    headers: [String: String],
    body: String?,
    completion: @escaping (Result<HttpResponse, any Error>) -> Void
  )
}

/// `http://host:4000` plus `/live` gives `ws://host:4000/live` (https gives wss).
public func toWebSocketUrl(_ base: String, _ path: String) -> String {
  var trimmed = Substring(base)
  while trimmed.hasSuffix("/") { trimmed = trimmed.dropLast() }
  let url = trimmed + path
  if url.hasPrefix("https://") { return "wss://" + url.dropFirst("https://".count) }
  if url.hasPrefix("http://") { return "ws://" + url.dropFirst("http://".count) }
  return String(url)
}
