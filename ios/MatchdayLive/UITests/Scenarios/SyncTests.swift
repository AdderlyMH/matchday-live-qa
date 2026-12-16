import MatchdayTestKit
import XCTest

/// SYNC-001, SYNC-002 and SYNC-003 (full-match-demo).
@MainActor
final class SyncTests: MatchdayUITestCase {
  func test_SYNC_001_memberWhoJoinsMidMatchSeesTheRightStateWithNothingReplayed() throws {
    // The app opens at t+2730000ms: evt-0001..0004 (kick-off, home goal, half time, ad break) were emitted before.
    let s = try start(Env.fullMatch, startAtMs: 2_730_000)
    XCTAssertTrue(exists("app-root"))
    XCTAssertFalse(exists("connection-banner"))
    XCTAssertEqual(text("score-home"), "1")
    XCTAssertEqual(text("score-away"), "0")
    XCTAssertEqual(text("match-period"), "Half time")
    XCTAssertEqual(text("match-clock"), "45:00")
    XCTAssertTrue(exists("ad-overlay"))
    XCTAssertEqual(text("player-state"), "ad")
    for n in 1...4 { XCTAssertFalse(exists("feed-item--evt-000\(n)"), "evt-000\(n) was not replayed") }
    XCTAssertEqual(
      hookFrames.announcements(containing: "Goal"), 0, "the goal scored before the app opened is not announced")

    // t+2760000ms ad_break_end, poll_open (same tick)
    try s.advanceTo(2_760_000)
    waitForGone("ad-overlay")
    waitForFeedItem("evt-0005")
    assertFeedItemOnce("evt-0005")
    waitForExists("poll-panel")
    waitForText("poll-question", "Who had the better first half?")
    waitForFeedItem("evt-0006")
    assertFeedItemOnce("evt-0006")

    // t+4980000ms away goal (poll_close and match_resume are emitted on the way)
    try s.advanceTo(4_980_000)
    waitForText("score-away", "1")
    XCTAssertEqual(text("score-home"), "1")
    waitForText("match-period", "Second half")
    waitForFeedItem("evt-0009")
    assertFeedItemOnce("evt-0009")
    waitForText("announcer", "Goal for Ironvale Foxes, K. Ostrander. Lumen Bay Lanterns 1, Ironvale Foxes 1.")
    XCTAssertEqual(hookFrames.announcements(containing: "Goal for Ironvale Foxes"), 1, "the goal is announced once")
    let ids = feedIds()
    XCTAssertEqual(ids.count, Set(ids).count, "every feed item has a different event id: \(ids)")
  }

  func test_SYNC_002_missedEventsAppearOnceAndInOrderAfterReconnecting() throws {
    let s = try start(Env.fullMatch)  // the app is open before t+0ms

    // t+0ms match_start
    try s.advanceTo(0)
    waitForText("match-period", "First half")
    waitForFeedItem("evt-0001")
    assertFeedItemOnce("evt-0001")

    // t+1000ms disconnect: the member's network is cut (net-switch DOWN)
    try s.advanceTo(1000)
    try net.down()
    // t+1000ms inject_disconnect: live-sim drops every /live socket at once
    try stack.injectDisconnect()
    waitForText("connection-banner", "Reconnecting...")
    XCTAssertEqual(text("score-home"), "0")
    XCTAssertEqual(text("match-period"), "First half")

    // t+754000ms home goal, while the client is offline
    try s.advanceTo(754_000)
    XCTAssertEqual(text("score-home"), "0")
    XCTAssertFalse(exists("feed-item--evt-0002"))
    XCTAssertEqual(text("connection-banner"), "Reconnecting...")

    // t+2700000ms half_time and ad_break_start, still offline
    try s.advanceTo(2_700_000)
    XCTAssertEqual(text("match-period"), "First half")
    XCTAssertFalse(exists("ad-overlay"))

    // reconnect: the network comes back; the client reconnects on its own backoff
    try net.up()
    waitForGone("connection-banner", timeout: Env.reconnectWait)
    waitForText("score-home", "1")
    waitForText("match-period", "Half time")
    XCTAssertTrue(exists("ad-overlay"))
    XCTAssertEqual(text("player-state"), "ad")
    for id in ["evt-0002", "evt-0003", "evt-0004"] {
      waitForFeedItem(id)
      assertFeedItemOnce(id)
    }
    // Resumed with since and run: evt-0001 from before the drop is still there (a reset
    // snapshot would have dropped the feed) and the replay came in seq order, newest first.
    XCTAssertEqual(feedIds(), ["evt-0004", "evt-0003", "evt-0002", "evt-0001"])
  }

  func test_SYNC_003_duplicatedEventAppearsOnceAndChangesTheScoreOnce() throws {
    let s = try start(Env.fullMatch)

    // t+0ms match_start
    try s.advanceTo(0)
    waitForFeedItem("evt-0001")
    assertFeedItemOnce("evt-0001")

    // t+754000ms home goal
    try s.advanceTo(754_000)
    waitForText("score-home", "1")
    XCTAssertEqual(text("score-away"), "0")
    waitForFeedItem("evt-0002")
    assertFeedItemOnce("evt-0002")
    waitForText("announcer", "Goal for Lumen Bay Lanterns, A. Brightwater. Lumen Bay Lanterns 1, Ironvale Foxes 0.")

    // t+760000ms inject_duplicate evt-0002: the same id and seq again
    try s.advanceTo(760_000)
    try stack.injectDuplicate("evt-0002")
    // XCUITest cannot see the socket (android reads its wire tap): to know the app
    // handled the duplicate, the next live event, sent after it on the same ordered
    // socket, is waited for (half time at t+2700000ms, past the scenario's last step).
    try s.advanceTo(2_700_000)
    waitForText("match-period", "Half time")
    XCTAssertEqual(text("score-home"), "1")
    assertFeedItemOnce("evt-0002")
    XCTAssertEqual(
      hookFrames.announcements(containing: "Goal for Lumen Bay Lanterns"), 1, "the goal is not announced a second time")
  }
}
