import Foundation

// A small Pact V4 file writer for the iOS consumer pacts (ADR 0013, phase 5B).
// There is no maintained free Swift message-pact library that runs on Linux,
// so MatchdayCore's consumer tests describe each interaction with this DSL,
// feed its example through the real decoders, clients and store, and record
// it only when their assertions pass. The file it writes is a Pact
// specification V4 file like the ones Pact JS and Pact JVM write, with the
// same matchers (type, integer, equality, regex, type with min for arrays),
// so live-sim and vote-service verify it with Pact's own verifier.
//
// Deterministic: object keys sorted, interactions sorted by description,
// two-space indent, LF, one final newline, no timestamps, no paths.

/// An exact JSON value (an example, or a request body).
public enum PactJSON: Sendable, Equatable {
  case null
  case bool(Bool)
  case int(Int)
  case string(String)
  case array([PactJSON])
  case object([String: PactJSON])
}

extension PactJSON: ExpressibleByNilLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral,
  ExpressibleByStringLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral
{
  public init(nilLiteral: ()) { self = .null }
  public init(booleanLiteral value: Bool) { self = .bool(value) }
  public init(integerLiteral value: Int) { self = .int(value) }
  public init(stringLiteral value: String) { self = .string(value) }
  public init(arrayLiteral elements: PactJSON...) { self = .array(elements) }
  public init(dictionaryLiteral elements: (String, PactJSON)...) {
    self = .object(Dictionary(elements, uniquingKeysWith: { _, last in last }))
  }
}

/// A matching rule, as Pact JS and Pact JVM write them.
public enum PactMatcher: Sendable, Equatable {
  /// `{"match":"type"}`: same JSON type (cascades to the children).
  case type
  /// `{"match":"type","min":n}`: an array of at least n items, each like the example item.
  case typeMin(Int)
  /// `{"match":"integer"}`
  case integer
  /// `{"match":"equality"}`
  case equality
  /// `{"match":"regex","regex":pattern}`
  case regex(String)

  var json: PactJSON {
    switch self {
    case .type: ["match": "type"]
    case .typeMin(let min): ["match": "type", "min": .int(min)]
    case .integer: ["match": "integer"]
    case .equality: ["match": "equality"]
    case .regex(let pattern): ["match": "regex", "regex": .string(pattern)]
    }
  }
}

/// A body with matchers: what the consumer relies on. Plain values are exact.
public indirect enum PactBody: Sendable, Equatable {
  case value(PactJSON)
  case object([String: PactBody])
  case array([PactBody])
  case matched(PactMatcher, PactBody)

  /// Same JSON type as the example (Pact JS `like`).
  public static func like(_ example: PactBody) -> PactBody { .matched(.type, example) }
  /// Any string (Pact JS `string`).
  public static func string(_ example: String) -> PactBody { .like(.value(.string(example))) }
  /// Any boolean (Pact JS `boolean`).
  public static func boolean(_ example: Bool) -> PactBody { .like(.value(.bool(example))) }
  /// Any whole number (Pact JS `integer`).
  public static func integer(_ example: Int) -> PactBody { .matched(.integer, .value(.int(example))) }
  /// A string matching [pattern] (Pact JS `regex`).
  public static func regex(_ pattern: String, _ example: String) -> PactBody {
    .matched(.regex(pattern), .value(.string(example)))
  }
  /// Exactly this value, said explicitly (Pact JS `equal`).
  public static func equal(_ example: PactBody) -> PactBody { .matched(.equality, example) }
  /// An array of at least [min] items, each like [item] (Pact JS `eachLike`).
  public static func eachLike(_ item: PactBody, min: Int = 1) -> PactBody {
    .matched(.typeMin(min), .array(Array(repeating: item, count: Swift.max(min, 1))))
  }

  /// The example the provider is expected to match, and the consumer is fed.
  public var example: PactJSON {
    switch self {
    case .value(let value): value
    case .object(let fields): .object(fields.mapValues(\.example))
    case .array(let items): .array(items.map(\.example))
    case .matched(_, let body): body.example
    }
  }

  /// Every matching rule, by Pact path (`$.event.seq`, `$.polls[*].state`).
  public var matchingRules: [String: [PactMatcher]] {
    var rules: [String: [PactMatcher]] = [:]
    collect(into: &rules, at: "$")
    return rules
  }

  private func collect(into rules: inout [String: [PactMatcher]], at path: String) {
    switch self {
    case .value:
      return
    case .object(let fields):
      for (key, body) in fields { body.collect(into: &rules, at: pactPath(path, key)) }
    case .array(let items):
      for (index, body) in items.enumerated() { body.collect(into: &rules, at: "\(path)[\(index)]") }
    case .matched(let matcher, let body):
      rules[path, default: []].append(matcher)
      if case .typeMin = matcher, case .array(let items) = body, let item = items.first {
        item.collect(into: &rules, at: "\(path)[*]")
      } else {
        body.collect(into: &rules, at: path)
      }
    }
  }
}

extension PactBody: ExpressibleByNilLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral,
  ExpressibleByStringLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral
{
  public init(nilLiteral: ()) { self = .value(.null) }
  public init(booleanLiteral value: Bool) { self = .value(.bool(value)) }
  public init(integerLiteral value: Int) { self = .value(.int(value)) }
  public init(stringLiteral value: String) { self = .value(.string(value)) }
  public init(arrayLiteral elements: PactBody...) { self = .array(elements) }
  public init(dictionaryLiteral elements: (String, PactBody)...) {
    self = .object(Dictionary(elements, uniquingKeysWith: { _, last in last }))
  }
}

/// `$.a` for a plain key, `$['polls.enabled']` for any other (Pact's path syntax).
func pactPath(_ parent: String, _ key: String) -> String {
  let plain =
    !key.isEmpty
    && key.unicodeScalars.allSatisfy {
      ("a"..."z").contains($0) || ("A"..."Z").contains($0) || ("0"..."9").contains($0) || $0 == "_"
    }
    && !("0"..."9").contains(key.unicodeScalars.first!)
  if plain { return "\(parent).\(key)" }
  return "\(parent)['\(key.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'"))']"
}

public struct PactProviderState: Sendable, Equatable {
  public var name: String
  public var params: [String: PactJSON]

  public init(_ name: String, params: [String: PactJSON] = [:]) {
    self.name = name
    self.params = params
  }

  var json: PactJSON {
    params.isEmpty ? ["name": .string(name)] : ["name": .string(name), "params": .object(params)]
  }
}

/// The request a consumer makes: matched exactly (method, path, the listed headers, the JSON body).
public struct PactRequest: Sendable, Equatable {
  public var method: String
  public var path: String
  public var headers: [String: String]
  public var body: PactJSON?

  public init(method: String, path: String, headers: [String: String] = [:], body: PactJSON? = nil) {
    self.method = method
    self.path = path
    self.headers = headers
    self.body = body
  }

  /// Why a request the client really made is not this one; empty when it is. Header names
  /// are case-insensitive; headers the pact does not list are allowed; the body is compared as JSON.
  public func mismatches(method: String, path: String, headers: [String: String], body: String?) -> [String] {
    var out: [String] = []
    if method.uppercased() != self.method.uppercased() { out.append("method: expected \(self.method), got \(method)") }
    if path != self.path { out.append("path: expected \(self.path), got \(path)") }
    let sent = Dictionary(headers.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { first, _ in first })
    for (name, value) in self.headers.sorted(by: { $0.key < $1.key }) where sent[name.lowercased()] != value {
      out.append("header \(name): expected \(value), got \(sent[name.lowercased()] ?? "none")")
    }
    switch (self.body, body) {
    case (nil, nil): break
    case (let expected?, let text?):
      let actual = try? JSONDecoder().decode(PactJSON.self, from: Data(text.utf8))
      if actual != expected { out.append("body: expected \(expected.jsonText(indent: nil)), got \(text)") }
    case (let expected?, nil): out.append("body: expected \(expected.jsonText(indent: nil)), got none")
    case (nil, let text?): out.append("body: expected none, got \(text)")
    }
    return out
  }
}

public struct PactResponse: Sendable, Equatable {
  public var status: Int
  public var body: PactBody?

  public init(status: Int, body: PactBody? = nil) {
    self.status = status
    self.body = body
  }

  /// The example answer as the consumer receives it: JSON text, or nil without a body.
  public var bodyText: String? { body.map { $0.example.jsonText(indent: nil) } }
}

public enum PactInteraction: Sendable, Equatable {
  /// A message the provider sends (Asynchronous/Messages).
  case message(description: String, state: PactProviderState, content: PactBody)
  /// An HTTP call (Synchronous/HTTP).
  case http(description: String, state: PactProviderState, request: PactRequest, response: PactResponse)

  public var description: String {
    switch self {
    case .message(let description, _, _), .http(let description, _, _, _): description
    }
  }

  var state: PactProviderState {
    switch self {
    case .message(_, let state, _), .http(_, let state, _, _): state
    }
  }

  /// A message's example as the consumer receives it on the socket: compact JSON text.
  public var messageText: String? {
    guard case .message(_, _, let content) = self else { return nil }
    return content.example.jsonText(indent: nil)
  }

  var json: PactJSON {
    switch self {
    case .message(let description, let state, let content):
      var fields: [String: PactJSON] = [
        "contents": jsonBody(content.example),
        "description": .string(description),
        "pending": false,
        "providerStates": [state.json],
        "type": "Asynchronous/Messages",
      ]
      if let rules = rulesJSON(content.matchingRules) { fields["matchingRules"] = ["body": rules] }
      return .object(fields)
    case .http(let description, let state, let request, let response):
      var req: [String: PactJSON] = ["method": .string(request.method), "path": .string(request.path)]
      var headers = request.headers.mapValues { PactJSON.array([.string($0)]) }
      if let body = request.body {
        req["body"] = jsonBody(body)
        if !headers.keys.contains(where: { $0.lowercased() == "content-type" }) {
          headers["Content-Type"] = ["application/json"]
        }
      }
      if !headers.isEmpty { req["headers"] = .object(headers) }
      var res: [String: PactJSON] = ["status": .int(response.status)]
      if let body = response.body {
        res["body"] = jsonBody(body.example)
        res["headers"] = ["Content-Type": ["application/json"]]
        if let rules = rulesJSON(body.matchingRules) { res["matchingRules"] = ["body": rules] }
      }
      return [
        "description": .string(description),
        "pending": false,
        "providerStates": [state.json],
        "request": .object(req),
        "response": .object(res),
        "type": "Synchronous/HTTP",
      ]
    }
  }
}

private func jsonBody(_ content: PactJSON) -> PactJSON {
  ["content": content, "contentType": "application/json", "encoded": false]
}

private func rulesJSON(_ rules: [String: [PactMatcher]]) -> PactJSON? {
  if rules.isEmpty { return nil }
  return .object(rules.mapValues { ["combine": "AND", "matchers": .array($0.map(\.json))] })
}

/// One consumer's pact with one provider.
public final class PactFile {
  public let consumer: String
  public let provider: String
  private var interactions: [String: PactInteraction] = [:]

  public init(consumer: String, provider: String) {
    self.consumer = consumer
    self.provider = provider
  }

  /// `<consumer>-<provider>.json`
  public var fileName: String { "\(consumer)-\(provider).json" }

  public var recorded: [PactInteraction] {
    interactions.keys.sorted().map { interactions[$0]! }
  }

  /// Adds an interaction. Two interactions with one description are a mistake in the test: refused.
  public func record(_ interaction: PactInteraction) throws {
    if interactions[interaction.description] != nil {
      throw PactWriterError("two interactions are described \"\(interaction.description)\"")
    }
    interactions[interaction.description] = interaction
  }

  /// The whole file, deterministic: same interactions, same bytes.
  public var text: String {
    let pact: PactJSON = [
      "consumer": ["name": .string(consumer)],
      "interactions": .array(recorded.map(\.json)),
      "metadata": ["pactSpecification": ["version": "4.0"]],
      "provider": ["name": .string(provider)],
    ]
    return pact.jsonText(indent: 0) + "\n"
  }

  /// Writes `<dir>/<consumer>-<provider>.json` from scratch. Returns the file.
  @discardableResult
  public func write(to dir: URL) throws -> URL {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let file = dir.appendingPathComponent(fileName)
    try Data(text.utf8).write(to: file)
    return file
  }
}

public struct PactWriterError: Error, Equatable, CustomStringConvertible {
  public let message: String
  public init(_ message: String) { self.message = message }
  public var description: String { message }
}

extension PactJSON: Decodable {
  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Int.self) {
      self = .int(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else if let value = try? container.decode([PactJSON].self) {
      self = .array(value)
    } else {
      self = .object(try container.decode([String: PactJSON].self))
    }
  }
}

extension PactJSON {
  /// JSON text, keys sorted. [indent] nil: compact; a level: pretty-printed with two spaces per level.
  public func jsonText(indent level: Int?) -> String {
    let pad = { (n: Int) in String(repeating: "  ", count: n) }
    switch self {
    case .null: return "null"
    case .bool(let value): return value ? "true" : "false"
    case .int(let value): return String(value)
    case .string(let value): return pactQuoted(value)
    case .array(let items):
      if items.isEmpty { return "[]" }
      guard let level else { return "[" + items.map { $0.jsonText(indent: nil) }.joined(separator: ",") + "]" }
      let inner = items.map { pad(level + 1) + $0.jsonText(indent: level + 1) }
      return "[\n" + inner.joined(separator: ",\n") + "\n" + pad(level) + "]"
    case .object(let fields):
      if fields.isEmpty { return "{}" }
      let keys = fields.keys.sorted()
      guard let level else {
        return "{" + keys.map { pactQuoted($0) + ":" + fields[$0]!.jsonText(indent: nil) }.joined(separator: ",") + "}"
      }
      let inner = keys.map { pad(level + 1) + pactQuoted($0) + ": " + fields[$0]!.jsonText(indent: level + 1) }
      return "{\n" + inner.joined(separator: ",\n") + "\n" + pad(level) + "}"
    }
  }
}

/// A JSON string literal: `"` and `\` escaped, control characters as short escapes or `\u00XX`.
func pactQuoted(_ value: String) -> String {
  var out = "\""
  for scalar in value.unicodeScalars {
    switch scalar {
    case "\"": out += "\\\""
    case "\\": out += "\\\\"
    case "\n": out += "\\n"
    case "\r": out += "\\r"
    case "\t": out += "\\t"
    case _ where scalar.value < 0x20:
      let hex = String(scalar.value, radix: 16)
      out += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
    default: out.unicodeScalars.append(scalar)
    }
  }
  return out + "\""
}
