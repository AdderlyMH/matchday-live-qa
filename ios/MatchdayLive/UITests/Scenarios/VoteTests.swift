import MatchdayTestKit
import XCTest

/// VOTE-001, VOTE-002, VOTE-004 and VOTE-005 (VOTE-003 has its own class:
/// two arrival orders). Names follow test-plan/FORMAT.md for iOS.
@MainActor
final class VoteTests: MatchdayUITestCase {
  private func votesFromMember() throws -> [Vote] { try stack.votes(from: "member-a") }

  func test_VOTE_001_memberVotesOnceAndTheVoteIsCountedOnce() throws {
    let s = try start(Env.vote003)

    // t+0ms ad_break_end (poll_open is emitted in the same tick; vote-service applied seq 2)
    try s.advanceTo(0)
    waitForGone("ad-overlay")

    // t+0ms poll_open
    waitForExists("poll-panel")
    waitForText("poll-count--option-b", "0")
    XCTAssertEqual(text("poll-vote-status") ?? "", "", "poll-vote-status is empty")

    // t+2000ms vote option-b (mobile: tap it). The request is held for a moment so the
    // in-flight state is observable as a condition, then let through.
    try s.advanceTo(2000)
    holdVotes()
    tap("poll-option--option-b")
    waitForVoteRequests(1)
    waitForText("poll-vote-status", "Vote sent")
    releaseVotes()
    waitForText("poll-vote-status", "Voted")
    waitForText("poll-count--option-b", "1")
    let counted = try votesFromMember()
    XCTAssertEqual(counted.map { "\($0.pollId) \($0.optionId)" }, ["poll-1 option-b"], "exactly one vote from member-a")

    // t+2500ms the member tries option-c
    try s.advanceTo(2500)
    tap("poll-option--option-c")  // XCUITest waits for the app to be idle after the tap
    XCTAssertEqual(text("poll-vote-status"), "Voted")
    XCTAssertEqual(text("poll-count--option-c"), "0")
    XCTAssertEqual(text("poll-count--option-b"), "1")
    XCTAssertEqual(try votesFromMember().count, 1, "no second vote was counted")
    XCTAssertEqual(hookVotes.votes.count, 1, "no second vote request was sent: \(hookVotes.votes)")
  }

  func test_VOTE_002_lostAnswerIsRetriedWithTheSameKeyAndCountedOnce() throws {
    let s = try start(Env.vote003)

    // t+0ms ad_break_end, poll_open
    try s.advanceTo(0)
    waitForGone("ad-overlay")
    waitForExists("poll-panel")

    // t+1000ms fail_next: the next vote is committed, then its connection is dropped
    try s.advanceTo(1000)
    try stack.failNext(1, mode: .dropResponseAfterCommit)
    XCTAssertEqual(text("poll-vote-status") ?? "", "", "nothing changes on screen")

    // t+2000ms vote option-b
    try s.advanceTo(2000)
    holdVotes()
    tap("poll-option--option-b")
    waitForVoteRequests(1)
    waitForText("poll-vote-status", "Vote sent")  // the first attempt has no answer yet
    releaseVotes()
    waitForText("poll-vote-status", "Voted")
    let attempts = hookVotes.votes
    XCTAssertGreaterThanOrEqual(attempts.count, 2, "the lost answer was retried: \(attempts)")
    XCTAssertNil(attempts.first?.status, "the first attempt got no answer (dropped after commit): \(attempts)")
    XCTAssertEqual(
      Set(attempts.compactMap(\.key)).count, 1, "every attempt carries the same Idempotency-Key: \(attempts)")
    XCTAssertEqual(attempts.last?.status, 200)
    XCTAssertEqual(attempts.last?.replay, true, "vote-service answered 200 with Idempotent-Replay: true")
    XCTAssertFalse(hookFrames.voteStatus.contains("Could not send vote"), "never showed Could not send vote")
    let counted = try votesFromMember()
    XCTAssertEqual(counted.count, 1)
    XCTAssertEqual(counted.first?.optionId, "option-b")
    XCTAssertEqual(counted.first?.idempotencyKey, attempts.first?.key, "the counted vote has the key of every attempt")
    waitForText("poll-count--option-b", "1")
  }

  func test_VOTE_004_voteArrivingAfterPollCloseIsNotCountedAndTheMemberIsTold() throws {
    let s = try start(Env.vote003)

    // t+0ms ad_break_end, poll_open
    try s.advanceTo(0)
    waitForGone("ad-overlay")
    waitForExists("poll-panel")

    // t+2000ms hold_vote_requests (the app's URLProtocol hook holds them before vote-service)
    try s.advanceTo(2000)
    holdVotes()

    // t+2100ms vote option-b
    try s.advanceTo(2100)
    tap("poll-option--option-b")
    waitForVoteRequests(1)
    waitForText("poll-vote-status", "Vote sent")
    XCTAssertEqual(try votesFromMember(), [], "the request is held: vote-service has no vote")

    // t+30000ms poll_close (advanceTo waited until vote-service applied seq 3)
    try s.advanceTo(30000)
    waitForText("poll-results-label", "Results")
    XCTAssertFalse(exists("poll-countdown"))
    assertOptionsAreResultRows()

    // t+30100ms release_vote_requests: the held request reaches vote-service after the close
    try s.advanceTo(30100)
    releaseVotes()
    waitForText("poll-vote-status", "Poll closed: vote not counted")
    XCTAssertEqual(hookVotes.votes.last?.status, 409, "vote-service answered 409 poll_closed")
    XCTAssertFalse(hookFrames.voteStatus.contains("Voted"), "never showed Voted: \(hookFrames.voteStatus)")
    XCTAssertEqual(try votesFromMember(), [])
    XCTAssertEqual(try stack.poll("poll-1").total, 0)
    for option in ["a", "b", "c"] { XCTAssertEqual(text("poll-count--option-\(option)"), "0") }
  }

  func test_VOTE_005_pollOpenedDuringAdBreakStaysHiddenUntilTheAdEnds() throws {
    try pollOpenedDuringAdBreakStaysHidden(.v1)
  }

  func test_VOTE_005_pollOpenedDuringAdBreakStaysHiddenUntilTheAdEnds__overlay_v2() throws {
    try pollOpenedDuringAdBreakStaysHidden(.v2)
  }

  private func pollOpenedDuringAdBreakStaysHidden(_ overlay: Overlay) throws {
    let s = try start(Env.pollDuringAd, overlay: overlay, traced: Traced(scenario: "VOTE-005"))
    XCTAssertTrue(exists("ad-overlay"), "ad-overlay is visible at scenario start")

    // t+0ms poll_open (seq 1) while the ad break plays
    try s.advanceTo(0)
    // The app received poll_open: its feed item is on screen. XCUITest's next
    // query waits until the app is idle, so it reads a painted frame.
    waitForFeedItem("evt-0001")
    XCTAssertTrue(exists("ad-overlay"), "ad-overlay is still visible after poll_open")
    XCTAssertFalse(exists("poll-panel"), "poll-panel does not exist while ad-overlay is visible (R-01)")
    XCTAssertEqual(text("player-state"), "ad")

    // t+5000ms ad_break_end (seq 2)
    try s.advanceTo(5000)
    waitForGone("ad-overlay")
    waitForExists("poll-panel")
    assertPollAppearsWithinOneFrameOfTheAdEnding()
    assertFirstOptionHasFocusAndIsReadFirst()
  }
}
