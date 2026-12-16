import XCTest

@testable import MatchdayCore

/// A socket the test drives by hand: push messages, drop it.
final class FakeSocket: ClientSocket {
  let url: String
  private let listener: SocketListener
  private(set) var closedByClient = false
  private(set) var isClosed = false

  init(url: String, listener: SocketListener) {
    self.url = url
    self.listener = listener
  }

  func close() {
    closedByClient = true
    drop(1000)
  }

  /// The query string the client connected with.
  var query: [String: String] {
    guard let mark = url.firstIndex(of: "?") else { return [:] }
    var result: [String: String] = [:]
    for pair in url[url.index(after: mark)...].split(separator: "&") where !pair.isEmpty {
      let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
      result[String(parts[0])] = parts.count > 1 ? String(parts[1]) : ""
    }
    return result
  }

  func send(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
    if isClosed {
      XCTFail("FakeSocket \(url): send after close", file: file, line: line)
      return
    }
    listener.onMessage(text)
  }

  func drop(_ code: Int = 1006) {
    if isClosed { return }
    isClosed = true
    listener.onClosed(code)
  }
}

final class FakeTransport: LiveTransport {
  private(set) var sockets: [FakeSocket] = []

  func open(url: String, listener: SocketListener) -> any ClientSocket {
    let socket = FakeSocket(url: url, listener: listener)
    sockets.append(socket)
    return socket
  }

  func last() -> FakeSocket {
    guard let socket = sockets.last else { fatalError("no socket made yet") }
    return socket
  }
}

struct RecordedRequest: Equatable {
  let method: String
  let url: String
  let headers: [String: String]
  let body: String?
}

/// A vote request the test answers by hand. The answer reaches the client at the next `time.run()`.
final class PendingVote {
  let request: RecordedRequest
  private let time: VirtualTime
  private let completion: (Result<HttpResponse, any Error>) -> Void

  init(request: RecordedRequest, time: VirtualTime, completion: @escaping (Result<HttpResponse, any Error>) -> Void) {
    self.request = request
    self.time = time
    self.completion = completion
  }

  func respond(_ status: Int, _ body: String?) {
    let completion = self.completion
    time.post { completion(.success(HttpResponse(status: status, body: body))) }
  }

  func failNetwork() {
    let completion = self.completion
    time.post { completion(.failure(TransportError("connection reset"))) }
  }
}

/// A fake of live-sim and vote-service over HTTP: GET /polls and GET /time
/// answer from fields the test sets (read when the answer arrives, at the
/// next `time.run()`); POST /polls/:id/votes waits until the test answers it.
/// Every request is recorded.
final class FakeHttp: HttpTransport {
  var pollsBody: String
  var pollsStatus: Int
  var timeBody: String
  private(set) var requests: [RecordedRequest] = []
  private(set) var votes: [PendingVote] = []
  private let time: VirtualTime

  init(
    time: VirtualTime,
    pollsBody: String = pollsJson(poll1),
    pollsStatus: Int = 200,
    timeBody: String = #"{"virtual_ms":0,"running":false,"mode":"manual"}"#
  ) {
    self.time = time
    self.pollsBody = pollsBody
    self.pollsStatus = pollsStatus
    self.timeBody = timeBody
  }

  func request(
    method: String,
    url: String,
    headers: [String: String],
    body: String?,
    completion: @escaping (Result<HttpResponse, any Error>) -> Void
  ) {
    let request = RecordedRequest(method: method, url: url, headers: headers, body: body)
    requests.append(request)
    let path = Self.path(of: url)
    if method == "GET" && path == "/polls" {
      time.post { [unowned self] in completion(.success(HttpResponse(status: pollsStatus, body: pollsBody))) }
    } else if method == "GET" && path == "/time" {
      time.post { [unowned self] in completion(.success(HttpResponse(status: 200, body: timeBody))) }
    } else if method == "POST" && Self.isVotePath(path) {
      votes.append(PendingVote(request: request, time: time, completion: completion))
    } else {
      time.post { completion(.success(HttpResponse(status: 404, body: #"{"error":"not found"}"#))) }
    }
  }

  func votePosts() -> [RecordedRequest] { requests.filter { $0.method == "POST" } }

  func lastVote() -> PendingVote {
    guard let vote = votes.last else { fatalError("no vote sent") }
    return vote
  }

  func count(endingWith suffix: String) -> Int { requests.filter { $0.url.hasSuffix(suffix) }.count }

  private static func path(of url: String) -> String {
    let afterScheme = url.range(of: "://").map { String(url[$0.upperBound...]) } ?? url
    guard let slash = afterScheme.firstIndex(of: "/") else { return "/" }
    return String(afterScheme[slash...])
  }

  /// `^/polls/[^/]+/votes$`
  private static func isVotePath(_ path: String) -> Bool {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    return parts.count == 4 && parts[0].isEmpty && parts[1] == "polls" && !parts[2].isEmpty && parts[3] == "votes"
  }
}
