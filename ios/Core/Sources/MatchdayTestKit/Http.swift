import Dispatch
import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// One HTTP call the harness made, kept for the failure artifacts (android
/// testkit ControlCall).
public struct ControlCall: Sendable, Equatable {
  public let method: String
  public let url: String
  public let body: String?
  /// nil when no answer came (a network error).
  public let status: Int?
  /// The answer (cut at 2000 characters), or the network error.
  public let response: String

  public init(method: String, url: String, body: String?, status: Int?, response: String) {
    self.method = method
    self.url = url
    self.body = body
    self.status = status
    self.response = response
  }

  public func render() -> String {
    "\(method) \(url)\(body.map { " \($0)" } ?? "") -> \(status.map(String.init) ?? "-") \(response)"
  }
}

/// A control call that failed: no answer, a non-2xx answer, or an answer the kit cannot read.
public struct StackError: Error, Equatable, CustomStringConvertible {
  public let description: String

  public init(_ description: String) { self.description = description }
}

/// Sends one request and returns the status and body, or throws if no answer came.
public typealias HttpSend = @Sendable (URLRequest) throws -> (status: Int, body: Data)

public enum Http {
  /// Bounds a hang: vote-service's wait-for-seq waits at most 10 s on the server.
  public static let timeoutSeconds = 20.0

  /// The real sender: URLSession, a bounded wait for the answer (not a delay:
  /// it returns as soon as the answer is in). XCUITest test methods are
  /// synchronous, so the kit is too.
  public static func urlSession(timeoutSeconds: Double = timeoutSeconds) -> HttpSend {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = timeoutSeconds
    config.urlCache = nil
    let session = URLSession(configuration: config)
    return { request in
      let done = DispatchSemaphore(value: 0)
      let box = AnswerBox()
      let task = session.dataTask(with: request) { data, response, error in
        box.set(data, response, error)
        done.signal()
      }
      task.resume()
      if done.wait(timeout: .now() + timeoutSeconds + 5) == .timedOut {
        task.cancel()
        throw StackError("no answer within \(Int(timeoutSeconds + 5)) s")
      }
      let (data, response, error) = box.get()
      if let error { throw StackError("network error: \(error.localizedDescription)") }
      guard let http = response as? HTTPURLResponse else { throw StackError("not an HTTP answer") }
      return (http.statusCode, data ?? Data())
    }
  }
}

private final class AnswerBox: @unchecked Sendable {
  private let lock = NSLock()
  private var value: (Data?, URLResponse?, (any Error)?) = (nil, nil, nil)

  func set(_ data: Data?, _ response: URLResponse?, _ error: (any Error)?) {
    lock.withLock { value = (data, response, error) }
  }

  func get() -> (Data?, URLResponse?, (any Error)?) { lock.withLock { value } }
}

/// JSON bodies, every call logged, a non-2xx answer thrown (android testkit Http).
final class HttpCaller: Sendable {
  private let send: HttpSend
  private let log: @Sendable (ControlCall) -> Void

  init(send: @escaping HttpSend, log: @escaping @Sendable (ControlCall) -> Void) {
    self.send = send
    self.log = log
  }

  /// Calls [url] and returns the answer's text. Throws StackError for no answer or a non-2xx answer.
  @discardableResult
  func call(_ method: String, _ url: String, body: String? = nil) throws -> String {
    guard let target = URL(string: url) else { throw StackError("not a URL: \(url)") }
    var request = URLRequest(url: target)
    request.httpMethod = method
    request.timeoutInterval = Http.timeoutSeconds
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "content-type")
      request.httpBody = Data(body.utf8)
    }
    let answer: (status: Int, body: Data)
    do {
      answer = try send(request)
    } catch {
      log(ControlCall(method: method, url: url, body: body, status: nil, response: "\(error)"))
      throw StackError("\(method) \(url): \(error)")
    }
    let text = String(decoding: answer.body, as: UTF8.self)
    let shown = text.count > 2000 ? String(text.prefix(2000)) + "…" : text
    log(ControlCall(method: method, url: url, body: body, status: answer.status, response: shown))
    guard (200..<300).contains(answer.status) else {
      throw StackError("\(method) \(url): HTTP \(answer.status) \(text)")
    }
    return text
  }
}

/// A JSON object, with typed reads that fail with the field's name.
struct JsonObject {
  let fields: [String: Any]
  let source: String

  init(_ text: String, from source: String) throws {
    guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
      throw StackError("\(source): not a JSON object: \(text.prefix(200))")
    }
    fields = object
    self.source = source
  }

  init(fields: [String: Any], source: String) {
    self.fields = fields
    self.source = source
  }

  func string(_ key: String) throws -> String {
    guard let value = fields[key] as? String else { throw StackError("\(source): no string \"\(key)\"") }
    return value
  }

  func int(_ key: String) throws -> Int {
    guard let value = fields[key] as? Int else { throw StackError("\(source): no integer \"\(key)\"") }
    return value
  }

  func bool(_ key: String) throws -> Bool {
    guard let value = fields[key] as? Bool else { throw StackError("\(source): no boolean \"\(key)\"") }
    return value
  }

  func object(_ key: String) throws -> JsonObject {
    guard let value = fields[key] as? [String: Any] else { throw StackError("\(source): no object \"\(key)\"") }
    return JsonObject(fields: value, source: "\(source).\(key)")
  }

  func objects(_ key: String) throws -> [JsonObject] {
    guard let value = fields[key] as? [[String: Any]] else { throw StackError("\(source): no array \"\(key)\"") }
    return value.enumerated().map { JsonObject(fields: $1, source: "\(source).\(key)[\($0)]") }
  }

  /// A JSON array at the top level, as objects.
  static func array(_ text: String, from source: String) throws -> [JsonObject] {
    guard let list = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [[String: Any]] else {
      throw StackError("\(source): not a JSON array of objects: \(text.prefix(200))")
    }
    return list.enumerated().map { JsonObject(fields: $1, source: "\(source)[\($0)]") }
  }
}

/// A JSON body with its keys in a stable order (so logs and tests compare as text).
func jsonBody(_ fields: [String: Any]) -> String {
  // JSONSerialization never fails on these plain values (strings, numbers, booleans).
  let data = (try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])) ?? Data("{}".utf8)
  return String(decoding: data, as: UTF8.self)
}
