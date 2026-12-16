import Foundation
import MatchdayCore

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// How long a request may go without an answer before URLSession gives up
/// (it then fails, and the core retries on its own backoff). Longer than
/// OkHttp's 10 s default, so a vote held by the phase 4C test hook is not cut short.
public let requestTimeoutSeconds: TimeInterval = 30

/// The one URLSession the app uses for HTTP and both WebSockets: no cache, no
/// cookies, no waiting for connectivity (a request with no network fails at
/// once and the core retries). [protocolClasses] go first, so a debug test hook
/// (URLProtocol) sees requests before the network does.
public func makeSession(protocolClasses: [AnyClass] = []) -> URLSession {
  let config = URLSessionConfiguration.ephemeral
  config.urlCache = nil
  config.requestCachePolicy = .reloadIgnoringLocalCacheData
  config.httpShouldSetCookies = false
  config.timeoutIntervalForRequest = requestTimeoutSeconds
  // waitsForConnectivity stays at its default, false (read-only on Linux).
  config.protocolClasses = protocolClasses + (config.protocolClasses ?? [])
  return URLSession(configuration: config)
}

/// The request the core asked for: method, headers (the Idempotency-Key among
/// them) and body; a body without a content type is JSON, as in android/app.
/// Throws for a URL that is not http(s).
public func makeURLRequest(method: String, url: String, headers: [String: String], body: String?) throws
  -> URLRequest
{
  guard let target = URL(string: url), let scheme = target.scheme?.lowercased(), scheme == "http" || scheme == "https"
  else { throw TransportError("\(method) \(url): invalid URL") }
  var request = URLRequest(url: target, timeoutInterval: requestTimeoutSeconds)
  request.httpMethod = method
  for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
  if let body {
    request.httpBody = Data(body.utf8)
    if request.value(forHTTPHeaderField: "Content-Type") == nil {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
  }
  return request
}

/// URLSession's answer as the core's: any HTTP status is an answer (the core
/// decides what it means); no answer at all is a failure.
func httpResult(data: Data?, response: URLResponse?, error: (any Error)?, label: String) -> Result<
  HttpResponse, any Error
> {
  if let error { return .failure(TransportError("\(label): no answer (\(error.localizedDescription))")) }
  guard let http = response as? HTTPURLResponse else { return .failure(TransportError("\(label): not an HTTP answer")) }
  return .success(HttpResponse(status: http.statusCode, body: data.map { String(decoding: $0, as: UTF8.self) } ?? ""))
}

/// HTTP over URLSession (android/app OkHttpHttpTransport). No retries here:
/// the core retries votes with the same Idempotency-Key. Every completion runs
/// on the core thread.
public final class URLSessionHttpTransport: HttpTransport {
  private let session: URLSession
  private let thread: any CoreThread

  public init(session: URLSession, thread: any CoreThread) {
    self.session = session
    self.thread = thread
  }

  public func request(
    method: String,
    url: String,
    headers: [String: String],
    body: String?,
    completion: @escaping (Result<HttpResponse, any Error>) -> Void
  ) {
    let reply = CoreBound(completion)
    let request: URLRequest
    do {
      request = try makeURLRequest(method: method, url: url, headers: headers, body: body)
    } catch {
      thread.post { reply.value(.failure(error)) }
      return
    }
    let label = "\(method) \(url)"
    let thread = self.thread
    session.dataTask(with: request) { data, response, error in
      let result = httpResult(data: data, response: response, error: error, label: label)
      thread.post { reply.value(result) }
    }.resume()
  }
}
