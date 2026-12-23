#if DEBUG
  // Debug builds only (ADR 0011): a release build compiles none of this file.
  //
  // The vote-request hook for phase 4C. XCUITest runs the app in another
  // process, so the hook is switched on by a launch argument
  // (-MATCHDAY_TEST_HOOKS) and driven by Darwin notifications the UI test
  // posts (TestHooksControl, in the app target). It sits in the app's
  // URLSession as a URLProtocol: it records every vote request with its
  // Idempotency-Key, and while "holding" it keeps vote requests on the client
  // side until released, so a test orders "close, then vote" exactly
  // (VOTE-004, R-13), as Android's OkHttp interceptor and tv-web's Puppeteer
  // request interception do.

  import Foundation

  #if canImport(FoundationNetworking)
    import FoundationNetworking
  #endif

  /// The names the UI tests use (from another process: they cannot import the app).
  enum TestHookNames {
    static let launchArgument = "-MATCHDAY_TEST_HOOKS"
    static let holdVotes = "org.matchday.live.testhooks.hold-votes"
    static let releaseVotes = "org.matchday.live.testhooks.release-votes"
    /// FOCUS-001's DOWN / UP: move VoiceOver focus as a swipe would (HookFocus).
    static let focusNext = "org.matchday.live.testhooks.focus-next"
    static let focusPrevious = "org.matchday.live.testhooks.focus-previous"
    /// FOCUS-001's BACK: run the screen's accessibility escape action (VoiceOver's two-finger Z).
    static let escape = "org.matchday.live.testhooks.escape"
    /// Show what the screen did since the last report (InvariantRecorder.reportActivity).
    static let reportActivity = "org.matchday.live.testhooks.report-activity"
  }

  struct RecordedVote: Equatable, Sendable {
    let url: String
    let idempotencyKey: String?
    let body: String?
    /// How the hook got the body (BodyRead.trace), for failure messages.
    let bodyTrace: String
  }

  /// `POST /polls/<id>/votes`.
  func isVoteRequest(_ request: URLRequest, method: String? = nil) -> Bool {
    guard (method ?? request.httpMethod)?.uppercased() == "POST", let url = request.url else { return false }
    let parts = url.path.split(separator: "/", omittingEmptySubsequences: false)
    return parts.count == 4 && parts[0].isEmpty && parts[1] == "polls" && !parts[2].isEmpty && parts[3] == "votes"
  }

  /// A request body as the hook read it, once.
  struct BodyRead: Sendable {
    /// The bytes; nil when the request has no body or the stream failed.
    let data: Data?
    /// The stream's error, if reading failed.
    let failure: String?
    /// What the hook saw: httpBody, httpBodyStream, bytes read, stream status.
    let trace: String
  }

  private let streamStatusNames = ["notOpen", "opening", "open", "reading", "writing", "atEnd", "closed", "error"]

  private func statusName(_ status: Stream.Status) -> String {
    let raw = Int(status.rawValue)
    return raw < streamStatusNames.count ? streamStatusNames[raw] : "status \(raw)"
  }

  /// Reads the request's body exactly once. Inside a URLProtocol, URLSession
  /// hands the body over as an unopened `httpBodyStream` (on Apple platforms
  /// even when the app set `httpBody`); a stream can be read only once, so the
  /// caller must use the returned bytes for everything (record and forward).
  func readBody(_ request: URLRequest) -> BodyRead {
    let streamSeen = request.httpBodyStream == nil ? "nil" : "set"
    if let body = request.httpBody {
      return BodyRead(data: body, failure: nil, trace: "httpBody=\(body.count) bytes, httpBodyStream=\(streamSeen)")
    }
    guard let stream = request.httpBodyStream else {
      return BodyRead(data: nil, failure: nil, trace: "httpBody=nil, httpBodyStream=nil")
    }
    let before = statusName(stream.streamStatus)
    stream.open()
    defer { stream.close() }
    var data = Data()
    var failure: String?
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
      let read = stream.read(&buffer, maxLength: buffer.count)
      if read > 0 {
        data.append(buffer, count: read)
        continue
      }
      if read < 0 {
        failure = stream.streamError.map { "\($0)" } ?? "read returned \(read)"
      }
      break  // 0: end of the stream (a zero-length body ends here at once)
    }
    let trace =
      "httpBody=nil, httpBodyStream=set (status before open: \(before), after reading: "
      + "\(statusName(stream.streamStatus))), bytesRead=\(data.count)"
      + (failure.map { ", error: \($0)" } ?? "")
    return BodyRead(data: failure == nil ? data : nil, failure: failure, trace: trace)
  }

  /// [request] as it goes on to the network, carrying [body] as httpBody.
  /// The stream is cleared FIRST: httpBody and httpBodyStream share one slot,
  /// and setting the stream (even to nil) clears httpBody. Clearing it after
  /// setting httpBody was the phase 4B bug that sent votes on with no body.
  func forwardable(_ request: URLRequest, body: Data?) -> URLRequest {
    var outgoing = request
    outgoing.httpBodyStream = nil
    outgoing.httpBody = body
    return outgoing
  }

  /// How a recorded vote was answered.
  struct AnswerRecord: Equatable, Sendable {
    let status: Int?
    let replay: Bool
    let error: String?
  }

  typealias VoteAnswer = Result<(HTTPURLResponse, Data), any Error>
  typealias VoteForwarder = @Sendable (URLRequest, @escaping @Sendable (VoteAnswer) -> Void) -> Void

  /// The hook's shared state: the records, the hold switch and the held votes.
  /// URLSession calls the URLProtocol on its own threads and the controls come
  /// from Darwin notifications, so everything is behind a lock.
  final class VoteHook: @unchecked Sendable {
    static let shared = VoteHook()

    private let lock = NSLock()
    private var holding = false
    private var held: [@Sendable () -> Void] = []
    private var recorded: [RecordedVote] = []
    /// The answer to each recorded vote, by its index in `recorded` (absent: no answer yet).
    private var answers: [Int: AnswerRecord] = [:]
    /// Bumped by reset: an answer that comes back after a reset belongs to no vote of the new list.
    private var generation = 0
    private var forwarder: VoteForwarder = VoteHook.overTheNetwork
    private var recordObserver: (@Sendable (RecordedVote) -> Void)?

    /// Called after each vote is recorded (tests wait on it).
    var onRecord: (@Sendable (RecordedVote) -> Void)? {
      get { lock.withLock { recordObserver } }
      set { lock.withLock { recordObserver = newValue } }
    }

    var votes: [RecordedVote] { lock.withLock { recorded } }
    var heldCount: Int { lock.withLock { held.count } }
    var isHolding: Bool { lock.withLock { holding } }

    /// What the UI tests read from `testhook-votes` (phase 4C): whether votes
    /// are held, how many, and every vote request with its Idempotency-Key,
    /// body and answer (status, Idempotent-Replay, or the network error; null
    /// while it has none). Keys sorted, so it reads the same every frame.
    var votesJSON: String {
      let snapshot: (holding: Bool, held: Int, votes: [RecordedVote], answers: [Int: AnswerRecord]) =
        lock.withLock { (self.holding, self.held.count, self.recorded, self.answers) }
      let list: [[String: Any]] = snapshot.votes.enumerated().map { index, vote in
        let answer = snapshot.answers[index]
        return [
          "path": URL(string: vote.url)?.path ?? vote.url,
          "key": vote.idempotencyKey ?? NSNull(),
          "body": vote.body ?? NSNull(),
          "status": answer?.status ?? NSNull(),
          "replay": answer?.replay ?? false,
          "error": answer?.error ?? NSNull(),
        ]
      }
      let document: [String: Any] = ["holding": snapshot.holding, "held": snapshot.held, "votes": list]
      // Plain strings, numbers, booleans and nulls: serialization cannot fail.
      let data = (try? JSONSerialization.data(withJSONObject: document, options: [.sortedKeys])) ?? Data()
      return String(decoding: data, as: UTF8.self)
    }

    /// Keeps every vote request from now on until `release`.
    func hold() { lock.withLock { holding = true } }

    /// Lets every held vote request go, in the order they came, and stops holding.
    func release() {
      let due: [@Sendable () -> Void] = lock.withLock {
        holding = false
        let due = held
        held.removeAll()
        return due
      }
      for send in due { send() }
    }

    /// Back to the start: nothing held or recorded; [forwarder] sends votes on (tests pass a fake).
    func reset(forwarder: @escaping VoteForwarder = VoteHook.overTheNetwork) {
      lock.withLock {
        holding = false
        held.removeAll()
        recorded.removeAll()
        answers.removeAll()
        generation += 1
        recordObserver = nil
        self.forwarder = forwarder
      }
    }

    /// Records [request] with [body] (read once by the caller), then sends it
    /// on with those same bytes, now or later if holding. A body that could
    /// not be read is recorded and answered with an error, never forwarded.
    func admit(_ request: URLRequest, body: BodyRead, deliver: @escaping @Sendable (VoteAnswer) -> Void) {
      let vote = RecordedVote(
        url: request.url?.absoluteString ?? "",
        idempotencyKey: request.value(forHTTPHeaderField: "Idempotency-Key"),
        body: body.data.map { String(decoding: $0, as: UTF8.self) },
        bodyTrace: body.trace
      )
      let request = forwardable(request, body: body.data)
      let unreadable = body.failure.map { failure in
        URLError(
          .cannotDecodeRawData,
          userInfo: [NSLocalizedDescriptionKey: "vote hook could not read the body: \(failure)"])
      }
      let (observer, sendNow): ((@Sendable (RecordedVote) -> Void)?, (@Sendable () -> Void)?) = lock.withLock {
        recorded.append(vote)
        let index = recorded.count - 1
        let generation = self.generation
        // The answer is noted before the app sees it, so a test that waits on the app reads it.
        let deliver: @Sendable (VoteAnswer) -> Void = { [weak self] answer in
          self?.note(answer, for: index, generation: generation)
          deliver(answer)
        }
        if let unreadable {
          return (recordObserver, { deliver(.failure(unreadable)) })
        }
        let forward = forwarder
        let send: @Sendable () -> Void = { forward(request, deliver) }
        if holding {
          held.append(send)
          return (recordObserver, nil)
        }
        return (recordObserver, send)
      }
      observer?(vote)
      sendNow?()
    }

    private func note(_ answer: VoteAnswer, for index: Int, generation: Int) {
      let record: AnswerRecord
      switch answer {
      case .success(let (response, _)):
        let replay = response.value(forHTTPHeaderField: "Idempotent-Replay")?.lowercased() == "true"
        record = AnswerRecord(status: response.statusCode, replay: replay, error: nil)
      case .failure(let error):
        record = AnswerRecord(status: nil, replay: false, error: "\(error)")
      }
      lock.withLock { if generation == self.generation { answers[index] = record } }
    }

    /// The real network: a plain session, without the hook in it.
    private static let network = URLSession(configuration: .ephemeral)

    static let overTheNetwork: VoteForwarder = { request, deliver in
      network.dataTask(with: request) { data, response, error in
        if let error {
          deliver(.failure(error))
        } else if let http = response as? HTTPURLResponse {
          deliver(.success((http, data ?? Data())))
        } else {
          deliver(.failure(URLError(.badServerResponse)))
        }
      }.resume()
    }
  }

  /// The URLProtocol the app's URLSession runs vote requests through when the
  /// hooks are on (AppWiring.protocolClasses).
  final class VoteRequestInterceptor: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { isVoteRequest(request) }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
      // First thing, and only here: the body stream is read once (readBody),
      // and those bytes are both recorded and forwarded.
      let body = readBody(request)
      let handle = ProtocolHandle(self)
      VoteHook.shared.admit(request, body: body) { answer in handle.finish(answer) }
    }

    /// The forwarded request runs to its end; URLSession drops an answer to a cancelled task.
    override func stopLoading() {}
  }

  /// URLProtocol is not Sendable; URLSession expects its client to be called
  /// from any of its threads (the hook answers from the forwarder's queue).
  private final class ProtocolHandle: @unchecked Sendable {
    private let urlProtocol: URLProtocol

    init(_ urlProtocol: URLProtocol) { self.urlProtocol = urlProtocol }

    func finish(_ answer: VoteAnswer) {
      let client = urlProtocol.client
      switch answer {
      case .success(let (response, data)):
        client?.urlProtocol(urlProtocol, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(urlProtocol, didLoad: data)
        client?.urlProtocolDidFinishLoading(urlProtocol)
      case .failure(let error):
        client?.urlProtocol(urlProtocol, didFailWithError: error)
      }
    }
  }
#endif
