import Foundation
import MatchdayCore
import MatchdayNet
import XCTest

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

// Small fakes over MatchdayCore's public protocols (the core's own fakes live
// in its test target, which an app target cannot import). Time moves only
// when the test moves it; nothing sleeps.

/// Timers and frames on virtual time, run when the test says.
final class ManualScheduler: Scheduler {
  private var timers: [(id: Int, due: Int, task: () -> Void)] = []
  private var frames: [(id: Int, task: () -> Void)] = []
  private var nextId = 0
  private(set) var nowMs = 0

  func schedule(afterMs delayMs: Int, _ task: @escaping () -> Void) -> Cancel {
    nextId += 1
    let id = nextId
    timers.append((id, nowMs + delayMs, task))
    return Cancel { [weak self] in self?.timers.removeAll { $0.id == id } }
  }

  func frame(_ task: @escaping () -> Void) -> Cancel {
    nextId += 1
    let id = nextId
    frames.append((id, task))
    return Cancel { [weak self] in self?.frames.removeAll { $0.id == id } }
  }

  /// Runs every timer due by now + [ms], in deadline order.
  func advance(_ ms: Int = 0) {
    let target = nowMs + ms
    while let next = timers.filter({ $0.due <= target }).min(by: { ($0.due, $0.id) < ($1.due, $1.id) }) {
      timers.removeAll { $0.id == next.id }
      nowMs = max(nowMs, next.due)
      next.task()
    }
    nowMs = target
  }

  /// Paints one frame: every frame task requested so far runs.
  func paint() {
    let due = frames
    frames.removeAll()
    for frame in due { frame.task() }
  }
}

final class FakeSocket: ClientSocket {
  let url: String
  private let listener: SocketListener
  private(set) var closed = false

  init(url: String, listener: SocketListener) {
    self.url = url
    self.listener = listener
  }

  func close() { closed = true }

  func send(_ text: String) { if !closed { listener.onMessage(text) } }

  func drop(_ code: Int = 1006) {
    if closed { return }
    closed = true
    listener.onClosed(code)
  }
}

final class FakeLiveTransport: LiveTransport {
  private(set) var sockets: [FakeSocket] = []

  func open(url: String, listener: SocketListener) -> any ClientSocket {
    let socket = FakeSocket(url: url, listener: listener)
    sockets.append(socket)
    return socket
  }

  func socket(_ prefix: String) -> FakeSocket? { sockets.last { $0.url.hasPrefix(prefix) } }
}

/// HTTP answered when the test calls `flush()`: GET /polls and GET /time from
/// fixtures, POST votes with the answer the test sets.
final class FakeHttp: HttpTransport {
  struct Sent {
    let method: String
    let url: String
    let headers: [String: String]
    let body: String?
  }

  private(set) var sent: [Sent] = []
  private var waiting: [() -> Void] = []
  var voteAnswer = HttpResponse(status: 201, body: Fixtures.accepted("option-b"))

  func request(
    method: String,
    url: String,
    headers: [String: String],
    body: String?,
    completion: @escaping (Result<HttpResponse, any Error>) -> Void
  ) {
    sent.append(Sent(method: method, url: url, headers: headers, body: body))
    let answer: HttpResponse
    if url.hasSuffix("/polls") {
      answer = HttpResponse(status: 200, body: Fixtures.polls)
    } else if url.hasSuffix("/time") {
      answer = HttpResponse(status: 200, body: #"{"virtual_ms":0,"running":false,"mode":"manual"}"#)
    } else {
      answer = voteAnswer
    }
    waiting.append { completion(.success(answer)) }
  }

  /// Answers everything sent so far (and what those answers send in turn).
  func flush() {
    while !waiting.isEmpty {
      let due = waiting
      waiting.removeAll()
      for answer in due { answer() }
    }
  }

  var votes: [Sent] { sent.filter { $0.method == "POST" } }
}

/// A WebSocket connection whose frames arrive from a background queue, as
/// URLSession's delegate queue delivers them.
final class BackgroundConnection: WebSocketConnection, @unchecked Sendable {
  private let lock = NSLock()
  private var frames: [String]
  private let background = DispatchQueue(label: "org.matchday.test.background")

  init(frames: [String]) { self.frames = frames }

  func start() {}

  func receive(_ handler: @escaping @Sendable (Result<WebSocketFrame, any Error>) -> Void) {
    let next: String? = lock.withLock { frames.isEmpty ? nil : frames.removeFirst() }
    // Nothing left: stay open (no answer), like a quiet live feed.
    guard let next else { return }
    background.async { handler(.success(.text(next))) }
  }

  func close() {}

  var serverCloseCode: Int? { nil }
}

enum Fixtures {
  static let polls =
    #"{"polls":[{"id":"poll-1","question":"Who will score next?","options":[{"id":"option-a","label":"Lumen Bay Lanterns"},{"id":"option-b","label":"Ironvale Foxes"},{"id":"option-c","label":"No more goals"}],"duration_ms":30000}]}"#

  /// The VOTE-003 moment just before t+0: half time, 1-0, an ad break playing, no poll yet.
  static func snapshot(adActive: Bool = true) -> String {
    #"{"type":"snapshot","snapshot":{"run":1,"virtual_ms":0,"last_seq":0,"match":{"home":{"id":"lumen-bay","name":"Lumen Bay Lanterns","short_name":"LBL"},"away":{"id":"ironvale","name":"Ironvale Foxes","short_name":"IVF"},"score":{"home":1,"away":0},"period":"half_time","match_clock_ms":2700000},"ad_break":{"active":\#(adActive),"started_at_ms":null},"poll":{"id":null,"question":null,"options":[],"state":"none","opened_at_ms":null,"closes_at_ms":null},"flags":{"polls.enabled":true}}}"#
  }

  static func event(_ seq: Int, _ type: String, payload: String = "{}", at: Int = 0) -> String {
    let id = "evt-" + String(repeating: "0", count: 4 - String(seq).count) + String(seq)
    return
      #"{"type":"event","event":{"id":"\#(id)","seq":\#(seq),"at":\#(at),"type":"\#(type)","payload":\#(payload)}}"#
  }

  static let adBreakEnd = event(1, "ad_break_end")
  static let pollOpen = event(2, "poll_open", payload: #"{"poll_id":"poll-1"}"#)
  static let pollClose = event(3, "poll_close", payload: #"{"poll_id":"poll-1"}"#, at: 30000)
  static let emptyTallies = #"{"type":"tally_snapshot","polls":[]}"#

  static func accepted(_ option: String) -> String {
    #"{"vote_id":"vote-1","poll_id":"poll-1","member_id":"member-a","option_id":"\#(option)","accepted_at_seq":2}"#
  }
}
