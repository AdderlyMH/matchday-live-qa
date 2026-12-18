import Foundation
import XCTest

@testable import MatchdayTestKit

/// The iOS pact writer (ADR 0013, phase 5B): the matchers come out as Pact JS
/// and Pact JVM write them, the file is Pact V4 and byte-for-byte stable, and
/// the request check refuses every way a request can differ.
final class PactWriterTests: XCTestCase {
  func test_plainValuesAreExactAndHaveNoRules() {
    let body: PactBody = ["type": "resumed", "run": 1, "reset": true, "id": nil, "list": [1, 2]]
    XCTAssertEqual(body.example, ["type": "resumed", "run": 1, "reset": true, "id": nil, "list": [1, 2]])
    XCTAssertEqual(body.matchingRules, [:])
  }

  func test_matchersGiveTheSameRulesAsPactJS() {
    let body: PactBody = [
      "type": "tally_snapshot",
      "polls": .eachLike([
        "poll_id": .string("poll-1"),
        "state": .equal("open"),
        "counts": .like(["option-a": 1]),
        "total": .integer(1),
        "code": .regex("^(open|closed)$", "open"),
        "seen": .boolean(true),
      ]),
    ]
    XCTAssertEqual(
      body.example,
      [
        "type": "tally_snapshot",
        "polls": [
          ["poll_id": "poll-1", "state": "open", "counts": ["option-a": 1], "total": 1, "code": "open", "seen": true]
        ],
      ]
    )
    XCTAssertEqual(
      body.matchingRules,
      [
        "$.polls": [.typeMin(1)],
        "$.polls[*].poll_id": [.type],
        "$.polls[*].state": [.equality],
        "$.polls[*].counts": [.type],
        "$.polls[*].total": [.integer],
        "$.polls[*].code": [.regex("^(open|closed)$")],
        "$.polls[*].seen": [.type],
      ]
    )
  }

  func test_rulesInsideALikeAndInsideAnExactArrayKeepTheirPaths() {
    let body: PactBody = [".odd key": .like(["n": .integer(2)]), "items": [.string("a"), "b"]]
    XCTAssertEqual(
      body.matchingRules,
      ["$['.odd key']": [.type], "$['.odd key'].n": [.integer], "$.items[0]": [.type]]
    )
  }

  func test_eachLikeWithAMinimumGivesThatManyExampleItems() {
    XCTAssertEqual(PactBody.eachLike(.integer(3), min: 2).example, [3, 3])
    XCTAssertEqual(PactBody.eachLike(.integer(3), min: 0).example, [3])
  }

  func test_pactPathsQuoteKeysThatAreNotPlainNames() {
    XCTAssertEqual(pactPath("$", "seq"), "$.seq")
    XCTAssertEqual(pactPath("$", "match_clock_ms"), "$.match_clock_ms")
    XCTAssertEqual(pactPath("$", "polls.enabled"), "$['polls.enabled']")
    XCTAssertEqual(pactPath("$", "option-a"), "$['option-a']")
    XCTAssertEqual(pactPath("$", "1st"), "$['1st']")
    XCTAssertEqual(pactPath("$", ""), "$['']")
    XCTAssertEqual(pactPath("$", "it's\\"), #"$['it\'s\\']"#)
  }

  func test_jsonTextIsSortedIndentedAndEscaped() {
    let value: PactJSON = ["b": [1, ["z": nil, "a": false]], "a": "q\"\\\n\r\t\u{01}é", "e": [], "o": [:]]
    XCTAssertEqual(
      value.jsonText(indent: nil),
      #"{"a":"q\"\\\n\r\t\u0001é","b":[1,{"a":false,"z":null}],"e":[],"o":{}}"#
    )
    XCTAssertEqual(
      value.jsonText(indent: 0),
      """
      {
        "a": "q\\"\\\\\\n\\r\\t\\u0001é",
        "b": [
          1,
          {
            "a": false,
            "z": null
          }
        ],
        "e": [],
        "o": {}
      }
      """
    )
  }

  func test_aMessageInteractionIsAPactV4AsynchronousMessage() throws {
    let file = PactFile(consumer: "ios", provider: "live-sim")
    try file.record(
      .message(
        description: "a resume on the same run",
        state: PactProviderState("full-match-demo has emitted events up to the first goal"),
        content: ["type": "resumed", "from_seq": .integer(1), "run": .integer(1)]
      )
    )
    XCTAssertEqual(
      file.text,
      """
      {
        "consumer": {
          "name": "ios"
        },
        "interactions": [
          {
            "contents": {
              "content": {
                "from_seq": 1,
                "run": 1,
                "type": "resumed"
              },
              "contentType": "application/json",
              "encoded": false
            },
            "description": "a resume on the same run",
            "matchingRules": {
              "body": {
                "$.from_seq": {
                  "combine": "AND",
                  "matchers": [
                    {
                      "match": "integer"
                    }
                  ]
                },
                "$.run": {
                  "combine": "AND",
                  "matchers": [
                    {
                      "match": "integer"
                    }
                  ]
                }
              }
            },
            "pending": false,
            "providerStates": [
              {
                "name": "full-match-demo has emitted events up to the first goal"
              }
            ],
            "type": "Asynchronous/Messages"
          }
        ],
        "metadata": {
          "pactSpecification": {
            "version": "4.0"
          }
        },
        "provider": {
          "name": "live-sim"
        }
      }

      """
    )
    XCTAssertEqual(file.recorded.first?.messageText, #"{"from_seq":1,"run":1,"type":"resumed"}"#)
  }

  func test_anHttpInteractionHasItsRequestResponseHeadersAndParams() throws {
    let file = PactFile(consumer: "ios", provider: "vote-service")
    let vote = PactInteraction.http(
      description: "a vote after the poll closed",
      state: PactProviderState("poll-1 is closed", params: ["member_id": "member-a"]),
      request: PactRequest(
        method: "POST",
        path: "/polls/poll-1/votes",
        headers: ["Idempotency-Key": "k-1"],
        body: ["member_id": "member-a", "option_id": "option-b"]
      ),
      response: PactResponse(status: 409, body: ["error": "poll_closed", "option_id": .string("option-a")])
    )
    try file.record(vote)
    let json = try XCTUnwrap(file.recorded.first).json
    XCTAssertEqual(
      json,
      [
        "description": "a vote after the poll closed",
        "pending": false,
        "providerStates": [["name": "poll-1 is closed", "params": ["member_id": "member-a"]]],
        "request": [
          "method": "POST",
          "path": "/polls/poll-1/votes",
          "headers": ["Idempotency-Key": ["k-1"], "Content-Type": ["application/json"]],
          "body": [
            "content": ["member_id": "member-a", "option_id": "option-b"], "contentType": "application/json",
            "encoded": false,
          ],
        ],
        "response": [
          "status": 409,
          "headers": ["Content-Type": ["application/json"]],
          "body": [
            "content": ["error": "poll_closed", "option_id": "option-a"], "contentType": "application/json",
            "encoded": false,
          ],
          "matchingRules": ["body": ["$.option_id": ["combine": "AND", "matchers": [["match": "type"]]]]],
        ],
        "type": "Synchronous/HTTP",
      ]
    )
    XCTAssertNil(vote.messageText)
    XCTAssertEqual(PactResponse(status: 409, body: ["error": "poll_closed"]).bodyText, #"{"error":"poll_closed"}"#)
  }

  func test_anHttpInteractionWithoutBodiesHasNoBodyHeadersOrRules() throws {
    let get = PactInteraction.http(
      description: "a request for the server time",
      state: PactProviderState("full-match-demo is loaded"),
      request: PactRequest(method: "GET", path: "/time", headers: ["content-type": "text/plain"]),
      response: PactResponse(status: 404)
    )
    XCTAssertEqual(
      get.json,
      [
        "description": "a request for the server time",
        "pending": false,
        "providerStates": [["name": "full-match-demo is loaded"]],
        "request": ["method": "GET", "path": "/time", "headers": ["content-type": ["text/plain"]]],
        "response": ["status": 404],
        "type": "Synchronous/HTTP",
      ]
    )
    XCTAssertNil(PactResponse(status: 404).bodyText)
    let withBody = PactInteraction.http(
      description: "d",
      state: PactProviderState("s"),
      request: PactRequest(method: "POST", path: "/p", headers: ["content-type": "application/json"], body: [:]),
      response: PactResponse(status: 200, body: ["ok": true])
    )
    guard case .object(let fields) = withBody.json, case .object(let request)? = fields["request"] else {
      return XCTFail("not an object")
    }
    XCTAssertEqual(request["headers"], ["content-type": ["application/json"]])  // not added twice
  }

  func test_interactionsAreSortedByDescriptionAndTheFileIsTheSameEveryTime() throws {
    func make(_ order: [String]) throws -> String {
      let file = PactFile(consumer: "ios", provider: "live-sim")
      for description in order {
        try file.record(.message(description: description, state: PactProviderState("s"), content: ["n": 1]))
      }
      return file.text
    }
    let one = try make(["b event", "a event", "c event"])
    XCTAssertEqual(one, try make(["c event", "b event", "a event"]))
    let descriptions = one.components(separatedBy: "\n").filter { $0.contains("\"description\"") }
    XCTAssertEqual(
      descriptions.map { $0.trimmingCharacters(in: .whitespaces) },
      [#""description": "a event","#, #""description": "b event","#, #""description": "c event","#]
    )
    XCTAssertTrue(one.hasSuffix("}\n"))
    XCTAssertFalse(one.contains("\r"))
  }

  func test_twoInteractionsWithOneDescriptionAreRefused() throws {
    let file = PactFile(consumer: "ios", provider: "live-sim")
    let interaction = PactInteraction.message(description: "same", state: PactProviderState("s"), content: [:])
    try file.record(interaction)
    XCTAssertThrowsError(try file.record(interaction)) { error in
      XCTAssertEqual(error as? PactWriterError, PactWriterError("two interactions are described \"same\""))
      XCTAssertEqual((error as? PactWriterError)?.description, "two interactions are described \"same\"")
    }
  }

  func test_writeReplacesTheFileInTheFolder() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("pact-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = PactFile(consumer: "ios", provider: "vote-service")
    XCTAssertEqual(file.fileName, "ios-vote-service.json")
    let first = try file.write(to: dir)
    try file.record(.message(description: "m", state: PactProviderState("s"), content: ["n": 1]))
    let second = try file.write(to: dir)
    XCTAssertEqual(first, second)
    XCTAssertEqual(try String(contentsOf: second, encoding: .utf8), file.text)
  }

  func test_theRequestCheckAcceptsTheSameRequest() {
    let request = PactRequest(
      method: "POST",
      path: "/polls/poll-1/votes",
      headers: ["Idempotency-Key": "k-1", "content-type": "application/json"],
      body: ["member_id": "member-a", "option_id": "option-a"]
    )
    XCTAssertEqual(
      request.mismatches(
        method: "post",
        path: "/polls/poll-1/votes",
        headers: ["idempotency-key": "k-1", "Content-Type": "application/json", "X-Extra": "1"],
        body: #"{"option_id":"option-a","member_id":"member-a"}"#
      ),
      []
    )
    XCTAssertEqual(
      PactRequest(method: "GET", path: "/time").mismatches(method: "GET", path: "/time", headers: [:], body: nil), [])
  }

  func test_theRequestCheckNamesEveryDifference() {
    let request = PactRequest(
      method: "POST", path: "/a", headers: ["Idempotency-Key": "k-1", "X-B": "b"], body: ["n": 1])
    XCTAssertEqual(
      request.mismatches(method: "PUT", path: "/b", headers: ["X-B": "c"], body: #"{"n":2}"#),
      [
        "method: expected POST, got PUT",
        "path: expected /a, got /b",
        "header Idempotency-Key: expected k-1, got none",
        "header X-B: expected b, got c",
        #"body: expected {"n":1}, got {"n":2}"#,
      ]
    )
    XCTAssertEqual(
      request.mismatches(method: "POST", path: "/a", headers: ["Idempotency-Key": "k-1", "X-B": "b"], body: nil),
      [
        #"body: expected {"n":1}, got none"#
      ])
    XCTAssertEqual(
      PactRequest(method: "GET", path: "/a").mismatches(method: "GET", path: "/a", headers: [:], body: "{}"),
      [
        "body: expected none, got {}"
      ])
    XCTAssertEqual(
      request.mismatches(
        method: "POST", path: "/a", headers: ["Idempotency-Key": "k-1", "X-B": "b"], body: "not json"),
      [
        #"body: expected {"n":1}, got not json"#
      ])
  }

  func test_pactJSONDecodesEveryJSONType() throws {
    let text = #"{"a":null,"b":true,"c":7,"d":"s","e":[1,"x"],"f":{"g":false}}"#
    XCTAssertEqual(
      try JSONDecoder().decode(PactJSON.self, from: Data(text.utf8)),
      ["a": nil, "b": true, "c": 7, "d": "s", "e": [1, "x"], "f": ["g": false]]
    )
  }

  func test_matchersAsJSON() {
    XCTAssertEqual(PactMatcher.type.json, ["match": "type"])
    XCTAssertEqual(PactMatcher.typeMin(1).json, ["match": "type", "min": 1])
    XCTAssertEqual(PactMatcher.integer.json, ["match": "integer"])
    XCTAssertEqual(PactMatcher.equality.json, ["match": "equality"])
    XCTAssertEqual(PactMatcher.regex("^a$").json, ["match": "regex", "regex": "^a$"])
  }
}
