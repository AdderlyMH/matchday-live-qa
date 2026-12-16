import Foundation

/// Where the app connects, and who votes.
public struct MatchSettings: Sendable, Equatable {
  public var member: String
  /// live-sim base URL, http(s), no trailing slash.
  public var liveUrl: String
  /// vote-service base URL, http(s), no trailing slash.
  public var voteUrl: String

  public init(member: String, liveUrl: String, voteUrl: String) {
    self.member = member
    self.liveUrl = liveUrl
    self.voteUrl = voteUrl
  }
}

/// HTTP calls to live-sim and vote-service over an injected `HttpTransport`
/// (a port of android/core MatchApi.kt; completions instead of suspend funs).
public final class MatchApi: SendVote {
  private let settings: MatchSettings
  private let http: any HttpTransport

  public init(settings: MatchSettings, http: any HttpTransport) {
    self.settings = settings
    self.http = http
  }

  /// A live-sim GET whose 2xx body [parse] reads; any other status, an
  /// unreadable body or no answer is a failure.
  private func get<T>(
    _ path: String,
    _ parse: @escaping (String?) -> T?,
    completion: @escaping (Result<T, any Error>) -> Void
  ) {
    http.request(method: "GET", url: settings.liveUrl + path, headers: [:], body: nil) { result in
      switch result {
      case .failure(let error):
        completion(.failure(error))
      case .success(let response) where !(200...299).contains(response.status):
        completion(.failure(TransportError("GET \(path): \(response.status)")))
      case .success(let response):
        if let value = parse(response.body) {
          completion(.success(value))
        } else {
          completion(.failure(TransportError("GET \(path): unreadable body")))
        }
      }
    }
  }

  /// live-sim `GET /polls`: every poll's configuration, before its poll_open arrives (R-01).
  public func getPolls(completion: @escaping (Result<[PollConfigWire], any Error>) -> Void) {
    get("/polls", parsePollsResponse, completion: completion)
  }

  /// live-sim `GET /time`: server virtual time and clock mode (R-05).
  public func getTime(completion: @escaping (Result<TimeResponse, any Error>) -> Void) {
    get("/time", parseTimeResponse, completion: completion)
  }

  /// vote-service `POST /polls/:id/votes`.
  public func send(_ request: VoteRequest, completion: @escaping (Result<VoteResponse, any Error>) -> Void) {
    let body = #"{"member_id":\#(jsonQuoted(request.memberId)),"option_id":\#(jsonQuoted(request.optionId))}"#
    http.request(
      method: "POST",
      url: "\(settings.voteUrl)/polls/\(encodePathSegment(request.pollId))/votes",
      headers: ["content-type": "application/json", "Idempotency-Key": request.idempotencyKey],
      body: body
    ) { result in
      completion(result.map { VoteResponse(status: $0.status, body: $0.body) })
    }
  }
}

/// Java's `URLEncoder.encode(value, UTF-8)` with `+` written as `%20`, as
/// android/core encodes a poll id in the path: letters, digits and `.-*_`
/// stay, every other UTF-8 byte is `%XX`.
func encodePathSegment(_ value: String) -> String {
  var out = ""
  for byte in value.utf8 {
    switch byte {
    case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
      UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "."), UInt8(ascii: "-"), UInt8(ascii: "*"),
      UInt8(ascii: "_"):
      out.unicodeScalars.append(Unicode.Scalar(byte))
    default:
      out += "%" + hexByte(byte).uppercased()
    }
  }
  return out
}

private func hexByte(_ byte: UInt8) -> String {
  let digits = Array("0123456789abcdef")
  return String([digits[Int(byte >> 4)], digits[Int(byte & 0x0f)]])
}

/// Makes one Idempotency-Key per poll: `<member>.<poll>.<128 random bits in hex>`,
/// at most 200 visible ASCII characters (vote-service's rule). [random] fills
/// the array with random bytes (SystemRandomNumberGenerator in the app).
public func createKeyMaker(member: String, random: @escaping (inout [UInt8]) -> Void) -> (String) -> String {
  { pollId in
    var bytes = [UInt8](repeating: 0, count: 16)
    random(&bytes)
    let hex = bytes.map(hexByte).joined()
    // Kotlin maps UTF-16 code units; so does this, so a key is the same on both platforms.
    let visible = "\(member).\(pollId)".utf16.map { unit in
      (0x21...0x7e).contains(unit) ? Character(Unicode.Scalar(UInt8(unit))) : "_"
    }
    return String(visible.prefix(200 - 33)) + "." + hex
  }
}
