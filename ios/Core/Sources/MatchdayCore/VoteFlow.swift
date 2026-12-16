// Sending one member's vote on one poll (risks R-03, R-13). A port of
// android/core VoteFlow.kt (itself a port of tv-web's vote-flow).
//
// - One Idempotency-Key per member and poll, made at the first attempt and
//   reused for every retry, so a retry after a lost answer is counted once.
// - "Voted" only on 201, or 200 (the idempotent replay). The server's answer
//   is authoritative; the client never guesses from its countdown.
// - Network errors, 5xx and 409 poll_not_open (vote-service has not applied
//   poll_open yet) are retried with backoff, up to `maxVoteAttempts`.
// - Once a vote is sending or counted, no vote for another option is sent.
//   After a failure only the same option can be sent again (same key: the
//   first attempt may have been committed).

public let maxVoteAttempts = 5

public struct VoteRequest: Sendable, Equatable {
  public var pollId: String
  public var memberId: String
  public var optionId: String
  public var idempotencyKey: String

  public init(pollId: String, memberId: String, optionId: String, idempotencyKey: String) {
    self.pollId = pollId
    self.memberId = memberId
    self.optionId = optionId
    self.idempotencyKey = idempotencyKey
  }
}

public struct VoteResponse: Sendable, Equatable {
  public var status: Int
  public var body: String?
}

/// Sends one attempt. [completion] gets a failure on a network error (no answer).
public protocol SendVote: AnyObject {
  func send(_ request: VoteRequest, completion: @escaping (Result<VoteResponse, any Error>) -> Void)
}

public enum VoteStatus: Sendable, Equatable {
  case idle
  case sending(optionId: String, attempt: Int)
  case voted(optionId: String)
  case alreadyVoted(optionId: String?)
  case pollClosed(optionId: String)
  case failed(optionId: String)
}

/// Not thread-safe: every call and callback runs on the scheduler's thread.
public final class VoteFlow {
  private let pollId: String
  private let memberId: String
  private let sender: any SendVote
  private let scheduler: any Scheduler
  /// Makes an Idempotency-Key: 1-200 visible ASCII characters.
  private let newKey: () -> String
  private let onChange: (VoteStatus) -> Void

  public private(set) var status: VoteStatus = .idle
  private var key: String?
  private var enabled = true
  private var disposed = false
  private var cancelRetry: Cancel?

  public init(
    pollId: String,
    memberId: String,
    sender: any SendVote,
    scheduler: any Scheduler,
    newKey: @escaping () -> String,
    onChange: @escaping (VoteStatus) -> Void = { _ in }
  ) {
    self.pollId = pollId
    self.memberId = memberId
    self.sender = sender
    self.scheduler = scheduler
    self.newKey = newKey
    self.onChange = onChange
  }

  /// Starts sending a vote. Returns false if this vote may not be sent now.
  @discardableResult
  public func vote(_ optionId: String) -> Bool {
    if disposed || !enabled { return false }
    switch status {
    case .idle: break
    case .failed(let failed) where failed == optionId: break
    default: return false
    }
    let idempotencyKey = key ?? newKey()
    key = idempotencyKey
    attempt(optionId, 1, idempotencyKey)
    return true
  }

  /// Kill switch (R-06): off refuses new votes and stops a scheduled retry.
  public func setEnabled(_ value: Bool) {
    if enabled == value { return }
    enabled = value
    if !value, let retry = cancelRetry, case .sending(let optionId, _) = status {
      retry.cancel()
      cancelRetry = nil
      set(.failed(optionId: optionId))
    }
  }

  public func dispose() {
    disposed = true
    cancelRetry?.cancel()
    cancelRetry = nil
  }

  private func set(_ next: VoteStatus) {
    status = next
    onChange(next)
  }

  private func attempt(_ optionId: String, _ attempt: Int, _ idempotencyKey: String) {
    cancelRetry = nil
    set(.sending(optionId: optionId, attempt: attempt))
    let request = VoteRequest(pollId: pollId, memberId: memberId, optionId: optionId, idempotencyKey: idempotencyKey)
    sender.send(request) { [weak self] result in
      let outcome: Outcome =
        switch result {
        case .success(let response): interpret(response, optionId)
        case .failure: .retry
        }
      self?.settle(optionId, attempt, idempotencyKey, outcome)
    }
  }

  private func settle(_ optionId: String, _ attempt: Int, _ idempotencyKey: String, _ outcome: Outcome) {
    if disposed { return }
    switch outcome {
    case .final(let status):
      set(status)
    case .retry:
      if attempt >= maxVoteAttempts || !enabled {
        set(.failed(optionId: optionId))
      } else {
        cancelRetry = scheduler.schedule(afterMs: backoffDelay(attempt - 1)) { [weak self] in
          self?.attempt(optionId, attempt + 1, idempotencyKey)
        }
      }
    }
  }
}

private enum Outcome {
  case retry
  case final(VoteStatus)
}

private func interpret(_ response: VoteResponse, _ optionId: String) -> Outcome {
  let status = response.status
  if status == 201 || status == 200 {
    let accepted = parseVoteAccepted(response.body)
    return .final(.voted(optionId: accepted?.optionId ?? optionId))
  }
  if status >= 500 { return .retry }
  let error = parseErrorBody(response.body)
  if status == 409 {
    switch error?.error {
    case "already_voted": return .final(.alreadyVoted(optionId: error?.optionId))
    case "poll_closed": return .final(.pollClosed(optionId: optionId))
    case "poll_not_open": return .retry
    default: break
    }
  }
  return .final(.failed(optionId: optionId))
}

/// The text of poll-vote-status (test-plan/element-ids.md). [label] turns an option id into its label.
public func voteStatusText(_ status: VoteStatus, label: (String) -> String = { $0 }) -> String {
  switch status {
  case .idle: ""
  case .sending: "Vote sent"
  case .voted: "Voted"
  case .alreadyVoted(let optionId): optionId.map { "Already voted: \(label($0))" } ?? "Already voted"
  case .pollClosed: "Poll closed: vote not counted"
  case .failed: "Could not send vote"
  }
}
