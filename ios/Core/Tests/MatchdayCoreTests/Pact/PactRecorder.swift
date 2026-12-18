import Foundation
import MatchdayTestKit
import XCTest

@testable import MatchdayCore

/// contracts/pacts in the checkout: this file is ios/Core/Tests/MatchdayCoreTests/Pact/PactRecorder.swift.
/// MATCHDAY_PACT_DIR overrides it.
func pactDirectory(file: String = #filePath) -> URL {
  if let dir = ProcessInfo.processInfo.environment["MATCHDAY_PACT_DIR"] { return URL(fileURLWithPath: dir) }
  var url = URL(fileURLWithPath: file)
  for _ in 0..<6 { url.deleteLastPathComponent() }
  return url.appendingPathComponent("contracts").appendingPathComponent("pacts")
}

/// Plays the part of Pact's mock server for one HTTP interaction, in process:
/// MatchApi's request must be the pact's request (method, path, the listed
/// headers, the JSON body), and gets the pact's example answer on the test's
/// virtual time. A request that does not match gets a 500, as from Pact's
/// mock server, and is reported.
final class PactHttpServer: HttpTransport {
  private let time: VirtualTime
  private let expected: PactRequest
  private let answer: PactResponse
  private(set) var received = 0
  private(set) var mismatches: [String] = []

  init(time: VirtualTime, request: PactRequest, response: PactResponse) {
    self.time = time
    self.expected = request
    self.answer = response
  }

  func request(
    method: String,
    url: String,
    headers: [String: String],
    body: String?,
    completion: @escaping (Result<HttpResponse, any Error>) -> Void
  ) {
    received += 1
    let path = Self.path(of: url)
    let problems = expected.mismatches(method: method, path: path, headers: headers, body: body)
    mismatches += problems
    let response =
      problems.isEmpty
      ? HttpResponse(status: answer.status, body: answer.bodyText)
      : HttpResponse(status: 500, body: #"{"error":"request does not match the pact"}"#)
    time.post { completion(.success(response)) }
  }

  /// `http://host:port/a/b` -> `/a/b`
  static func path(of url: String) -> String {
    let afterScheme = url.range(of: "://").map { String(url[$0.upperBound...]) } ?? url
    guard let slash = afterScheme.firstIndex(of: "/") else { return "/" }
    return String(afterScheme[slash...])
  }
}

/// iOS's consumer pact with one provider (ADR 0013, phase 5B). Each interaction
/// runs through MatchdayCore's real code and is recorded only when the
/// assertions made for it pass; `write()` puts the recorded ones in
/// contracts/pacts/ios-<provider>.json, from scratch, sorted by description.
///
/// One test method per pact: `swift test --parallel` may run test methods in
/// separate processes, and the file must hold every interaction.
final class PactRecorder {
  let pact: PactFile
  private unowned let test: XCTestCase

  init(provider: String, test: XCTestCase) {
    pact = PactFile(consumer: "ios", provider: provider)
    self.test = test
  }

  private var failures: Int { test.testRun?.totalFailureCount ?? 0 }

  /// A message the provider sends; [check] gets it as JSON text, as the socket delivers it.
  func message(
    _ description: String,
    given state: PactProviderState,
    _ content: PactBody,
    file: StaticString = #filePath,
    line: UInt = #line,
    check: (String) throws -> Void
  ) {
    let interaction = PactInteraction.message(description: description, state: state, content: content)
    run(interaction, file: file, line: line) { try check(interaction.messageText!) }
  }

  /// An HTTP call; [check] drives the client against the in-process server.
  func http(
    _ description: String,
    given state: PactProviderState,
    request: PactRequest,
    response: PactResponse,
    file: StaticString = #filePath,
    line: UInt = #line,
    check: (_ server: (VirtualTime) -> PactHttpServer) throws -> Void
  ) {
    var servers: [PactHttpServer] = []
    run(.http(description: description, state: state, request: request, response: response), file: file, line: line) {
      try check { time in
        let server = PactHttpServer(time: time, request: request, response: response)
        servers.append(server)
        return server
      }
      let received = servers.map(\.received).reduce(0, +)
      XCTAssertEqual(
        received, 1, "\(description): the client should make the pact's request once", file: file, line: line)
      for problem in servers.flatMap(\.mismatches) {
        XCTFail("\(description): \(problem)", file: file, line: line)
      }
    }
  }

  private func run(_ interaction: PactInteraction, file: StaticString, line: UInt, body: () throws -> Void) {
    guard test.testRun != nil else {
      XCTFail("no test run: cannot tell whether \"\(interaction.description)\" passed", file: file, line: line)
      return
    }
    let before = failures
    do {
      try body()
    } catch {
      XCTFail("\(interaction.description): \(error)", file: file, line: line)
    }
    guard failures == before else { return }  // not recorded: the client does not do what the pact says
    do {
      try pact.record(interaction)
    } catch {
      XCTFail("\(error)", file: file, line: line)
    }
  }

  func write(file: StaticString = #filePath, line: UInt = #line) {
    do {
      try pact.write(to: pactDirectory())
    } catch {
      XCTFail("writing \(pact.fileName): \(error)", file: file, line: line)
    }
  }
}
