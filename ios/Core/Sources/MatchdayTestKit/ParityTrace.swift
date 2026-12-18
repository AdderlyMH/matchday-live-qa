import Foundation

// The parity trace (phase 7B, R-07, docs/adr/0015), iOS side: the model of
// test-plan/parity/src/trace.ts (format 1) and its normalisation, plain Swift
// so it is unit-tested on Linux. The UI tests (MatchdayLive/UITests, Support/
// ParityTracer.swift) fill it from an accessibility snapshot of the app and
// the debug-only hook elements, and attach it to the result bundle; next to
// the xcresult-to-JUnit step, `xcresult-to-junit parity` writes it to
// reports/parity/ios/.

public let traceFormat = 1
public let invariantCodes = ["I1", "I2", "I3", "I4"]

public struct TraceElement: Sendable, Equatable {
  /// The element's XCUIElement type ("button", "staticText", "other").
  public var tag: String
  /// The nearest ancestor with a shared id, then the type of each element between ("poll-panel>other").
  public var path: String
  public var visible: Bool
  /// Its label (what VoiceOver reads as its name).
  public var text: String
  /// What VoiceOver or the D-pad see besides the label: value, enabled, selected.
  public var attrs: [String: String]

  public init(tag: String, path: String, visible: Bool, text: String, attrs: [String: String]) {
    self.tag = tag
    self.path = path
    self.visible = visible
    self.text = text
    self.attrs = attrs
  }
}

public struct TraceRequest: Sendable, Equatable {
  public var method: String
  public var path: String
  public var query: [String: String]
  public var headers: [String: String]
  /// The body as sent (JSON text); written as parsed JSON when it parses.
  public var body: String?
}

public struct TraceConnection: Sendable, Equatable {
  public var path: String
  public var since: String?
  public var run: String?
}

public struct TraceStep: Sendable, Equatable {
  public var index: Int
  public var label: String
  public var overlayVersion: String?
  public var order: [String]
  public var elements: [String: TraceElement]
  public var focus: String?
  public var focusPath: [String?]
  public var announcer: String?
  public var announced: [String]
  public var invariants: [String: Int]
  public var requests: [TraceRequest]
  public var connections: [TraceConnection]

  public init(
    index: Int, label: String, overlayVersion: String?, order: [String], elements: [String: TraceElement],
    focus: String?, focusPath: [String?], announcer: String?, announced: [String], invariants: [String: Int],
    requests: [TraceRequest], connections: [TraceConnection]
  ) {
    self.index = index
    self.label = label
    self.overlayVersion = overlayVersion
    self.order = order
    self.elements = elements
    self.focus = focus
    self.focusPath = focusPath
    self.announcer = announcer
    self.announced = announced
    self.invariants = invariants
    self.requests = requests
    self.connections = connections
  }
}

public struct Trace: Sendable, Equatable {
  public var platform: String
  public var scenario: String
  public var variant: String?
  public var overlay: String
  public var test: String
  public var steps: [TraceStep]

  public init(platform: String, scenario: String, variant: String?, overlay: String, test: String, steps: [TraceStep]) {
    self.platform = platform
    self.scenario = scenario
    self.variant = variant
    self.overlay = overlay
    self.test = test
    self.steps = steps
  }

  /// <scenario>[-<variant>].<overlay>.json, the name test-plan/parity pairs on.
  public var fileName: String { "\(variant.map { "\(scenario)-\($0)" } ?? scenario).\(overlay).json" }

  /// The trace as JSON, keys sorted.
  public func json() throws -> Data {
    let document: [String: Any] = [
      "format": traceFormat, "platform": platform, "scenario": scenario, "variant": variant ?? NSNull(),
      "overlay": overlay, "test": test, "steps": steps.map(stepJson),
    ]
    return try JSONSerialization.data(withJSONObject: document, options: [.sortedKeys, .prettyPrinted])
  }
}

private func orNull(_ value: String?) -> Any { value ?? NSNull() }

private func bodyJson(_ body: String?) -> Any {
  guard let body, !body.isEmpty else { return NSNull() }
  return (try? JSONSerialization.jsonObject(with: Data(body.utf8), options: [.fragmentsAllowed])) ?? body
}

private func stepJson(_ s: TraceStep) -> [String: Any] {
  [
    "index": s.index, "label": s.label, "overlayVersion": orNull(s.overlayVersion), "order": s.order,
    "elements": s.elements.mapValues { e -> [String: Any] in
      ["tag": e.tag, "path": e.path, "visible": e.visible, "text": e.text, "attrs": e.attrs]
    },
    "focus": orNull(s.focus), "focusPath": s.focusPath.map(orNull), "announcer": orNull(s.announcer),
    "announced": s.announced,
    "invariants": Dictionary(uniqueKeysWithValues: invariantCodes.map { ($0, s.invariants[$0] ?? 0) }),
    "requests": s.requests.map { r -> [String: Any] in
      ["method": r.method, "path": r.path, "query": r.query, "headers": r.headers, "body": bodyJson(r.body)]
    },
    "connections": s.connections.map { c -> [String: Any] in
      ["path": c.path, "since": orNull(c.since), "run": orNull(c.run)]
    },
  ]
}

/// The app's vote requests as trace entries (the debug vote hook records
/// them): vote-service's "/vote" prefix as in tv-web's traces, and
/// Idempotency-Key values as <key-N>, N counting distinct keys in order of
/// first use, so a retry with the same key and a new key are told apart.
public struct TraceRequests: Sendable {
  private var keys: [String: String] = [:]

  public init() {}

  public mutating func vote(path: String, key: String?, body: String?) -> TraceRequest {
    var headers: [String: String] = [:]
    if let key {
      if keys[key] == nil { keys[key] = "<key-\(keys.count + 1)>" }
      headers["idempotency-key"] = keys[key]
    }
    return TraceRequest(method: "POST", path: "/vote\(path)", query: [:], headers: headers, body: body)
  }
}

/// New violations by invariant code: testhook-violations gives a count and
/// the first violation's text, so the count goes to that violation's code.
public func countInvariants(newViolations: Int, first: String?) -> [String: Int] {
  var counts = Dictionary(uniqueKeysWithValues: invariantCodes.map { ($0, 0) })
  guard newViolations > 0 else { return counts }
  let code = invariantCodes.first { first?.contains($0) == true } ?? "I4"
  counts[code] = newViolations
  return counts
}

/// The announcer texts seen during a step that were new, in order; [before] is its text when the step began.
public func newAnnouncements(before: String?, seen: [String]) -> [String] {
  var out: [String] = []
  var last = before
  for text in seen {
    if text != last && !text.isEmpty { out.append(text) }
    last = text
  }
  return out
}

/// Repeats collapsed: [a, a, b, a] becomes [a, b, a].
public func collapseRepeats<T: Equatable>(_ values: [T]) -> [T] {
  var out: [T] = []
  for value in values where out.last != value { out.append(value) }
  return out
}
