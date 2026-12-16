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
  }

  struct RecordedVote: Equatable, Sendable {
    let url: String
    let idempotencyKey: String?
    let body: String?
  }

  /// `POST /polls/<id>/votes`.
  func isVoteRequest(_ request: URLRequest, method: String? = nil) -> Bool {
    guard (method ?? request.httpMethod)?.uppercased() == "POST", let url = request.url else { return false }
    let parts = url.path.split(separator: "/", omittingEmptySubsequences: false)
    return parts.count == 4 && parts[0].isEmpty && parts[1] == "polls" && !parts[2].isEmpty && parts[3] == "votes"
  }

  /// The request's body. Inside a URLProtocol, URLSession on Apple platforms
  /// has moved it into `httpBodyStream`; read it back from there.
  func requestBody(_ request: URLRequest) -> Data? {
    if let body = request.httpBody { return body }
    guard let stream = request.httpBodyStream else { return nil }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
      let read = stream.read(&buffer, maxLength: buffer.count)
      if read <= 0 { break }
      data.append(buffer, count: read)
    }
    return data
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
    private var forwarder: VoteForwarder = VoteHook.overTheNetwork
    private var recordObserver: (@Sendable (RecordedVote) -> Void)?

    /// Called after each vote is recorded (tests wait on it).
    var onRecord: (@Sendable (RecordedVote) -> Void)? {
      get { lock.withLock { recordObserver } }
      set { lock.withLock { recordObserver = newValue } }
    }

    var votes: [RecordedVote] { lock.withLock { recorded } }
    var heldCount: Int { lock.withLock { held.count } }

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
        recordObserver = nil
        self.forwarder = forwarder
      }
    }

    /// Records [request], then sends it on now, or later if holding.
    func admit(_ request: URLRequest, deliver: @escaping @Sendable (VoteAnswer) -> Void) {
      let vote = RecordedVote(
        url: request.url?.absoluteString ?? "",
        idempotencyKey: request.value(forHTTPHeaderField: "Idempotency-Key"),
        body: request.httpBody.map { String(decoding: $0, as: UTF8.self) }
      )
      let (observer, sendNow): ((@Sendable (RecordedVote) -> Void)?, (@Sendable () -> Void)?) = lock.withLock {
        recorded.append(vote)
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
      var outgoing = request
      // Apple platforms hand a URLProtocol the body as a stream (requestBody reads it).
      // swift-corelibs-foundation (Linux) hands it no body at all; the app never runs there.
      outgoing.httpBody = requestBody(request)
      outgoing.httpBodyStream = nil
      let handle = ProtocolHandle(self)
      VoteHook.shared.admit(outgoing) { answer in handle.finish(answer) }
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
