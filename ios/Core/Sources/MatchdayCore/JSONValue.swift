import Foundation

/// A JSON value. The wire parsers are built on it instead of `Codable` models,
/// so they can be as loose as android/core's kotlinx setup (R-08): unknown
/// fields are ignored, a value of the wrong type makes only its message
/// unreadable, and nothing ever throws out of a parser.
public enum JSONValue: Sendable, Hashable {
  case null
  case bool(Bool)
  case int(Int)
  case double(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])
}

extension JSONValue: Decodable {
  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    // Bool first: Foundation's JSONDecoder never reads a number as a Bool,
    // so `1` stays a number and `true` stays a boolean (MessagesTests checks it).
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Int.self) {
      self = .int(value)
    } else if let value = try? container.decode(Double.self) {
      self = .double(value)
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else if let value = try? container.decode([JSONValue].self) {
      self = .array(value)
    } else {
      self = .object(try container.decode([String: JSONValue].self))
    }
  }
}

extension JSONValue {
  /// The value as compact JSON text, object keys sorted (stable output).
  public var jsonText: String {
    switch self {
    case .null: "null"
    case .bool(let value): value ? "true" : "false"
    case .int(let value): String(value)
    case .double(let value): String(value)
    case .string(let value): jsonQuoted(value)
    case .array(let values): "[" + values.map(\.jsonText).joined(separator: ",") + "]"
    case .object(let fields):
      "{" + fields.keys.sorted().map { jsonQuoted($0) + ":" + fields[$0]!.jsonText }.joined(separator: ",") + "}"
    }
  }
}

extension JSONValue: ExpressibleByNilLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral,
  ExpressibleByFloatLiteral, ExpressibleByStringLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral
{
  public init(nilLiteral: ()) { self = .null }
  public init(booleanLiteral value: Bool) { self = .bool(value) }
  public init(integerLiteral value: Int) { self = .int(value) }
  public init(floatLiteral value: Double) { self = .double(value) }
  public init(stringLiteral value: String) { self = .string(value) }
  public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
  public init(dictionaryLiteral elements: (String, JSONValue)...) {
    self = .object(Dictionary(elements, uniquingKeysWith: { _, last in last }))
  }
}

/// Parses JSON text (any value at the top, as kotlinx does); nil when it is not JSON.
func parseJSON(_ text: String) -> JSONValue? {
  try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
}

/// [value] as a JSON string literal, quotes and escapes included (kotlinx's
/// rules: `"` and `\` escaped, control characters as short escapes or `\u00XX`).
func jsonQuoted(_ value: String) -> String {
  var out = "\""
  for scalar in value.unicodeScalars {
    switch scalar {
    case "\"": out += "\\\""
    case "\\": out += "\\\\"
    case "\n": out += "\\n"
    case "\r": out += "\\r"
    case "\t": out += "\\t"
    case "\u{08}": out += "\\b"
    case "\u{0C}": out += "\\f"
    case _ where scalar.value < 0x20:
      let hex = String(scalar.value, radix: 16)
      out += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
    default: out.unicodeScalars.append(scalar)
    }
  }
  return out + "\""
}

/// A field that is missing, null or of the wrong type where the wire format
/// does not allow it: the message that holds it is unreadable.
struct WireError: Error {}

/// Typed, strict reads of one JSON object's fields. Unknown fields are never
/// looked at. Required fields must be present with the right type; optional
/// ones may be missing or null; defaulted ones may be missing (not null).
struct Fields {
  let values: [String: JSONValue]

  init(_ value: JSONValue?) throws {
    guard case .object(let values)? = value else { throw WireError() }
    self.values = values
  }

  func string(_ key: String) throws -> String {
    guard case .string(let value)? = values[key] else { throw WireError() }
    return value
  }

  func int(_ key: String) throws -> Int {
    guard case .int(let value)? = values[key] else { throw WireError() }
    return value
  }

  func bool(_ key: String) throws -> Bool {
    guard case .bool(let value)? = values[key] else { throw WireError() }
    return value
  }

  func optionalString(_ key: String) throws -> String? {
    switch values[key] {
    case nil, .null?: return nil
    case .string(let value)?: return value
    default: throw WireError()
    }
  }

  func optionalInt(_ key: String) throws -> Int? {
    switch values[key] {
    case nil, .null?: return nil
    case .int(let value)?: return value
    default: throw WireError()
    }
  }

  func optionalBool(_ key: String) throws -> Bool? {
    switch values[key] {
    case nil, .null?: return nil
    case .bool(let value)?: return value
    default: throw WireError()
    }
  }

  func bool(_ key: String, default fallback: Bool) throws -> Bool {
    values[key] == nil ? fallback : try bool(key)
  }

  func object(_ key: String) throws -> Fields { try Fields(values[key]) }

  /// An object field that defaults to empty when missing.
  func objectOrEmpty(_ key: String) throws -> [String: JSONValue] {
    values[key] == nil ? [:] : try Fields(values[key]).values
  }

  func array(_ key: String) throws -> [JSONValue] {
    guard case .array(let value)? = values[key] else { throw WireError() }
    return value
  }

  /// An object whose values are all whole numbers.
  func intMap(_ key: String) throws -> [String: Int] {
    try object(key).values.mapValues { value in
      guard case .int(let number) = value else { throw WireError() }
      return number
    }
  }
}
