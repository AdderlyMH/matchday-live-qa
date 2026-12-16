import Foundation
import MatchdayCore
import MatchdayNet
import Observation
import XCTest

@testable import MatchdayLive

/// The view model over a real MatchStore with fake transports: it publishes
/// every store state on the main actor, and passes the member's input on.
final class MatchViewModelTests: XCTestCase {
  /// A store over fakes and a view model on it, on the main actor (the test thread).
  @MainActor
  private final class Env {
    let scheduler = ManualScheduler()
    let live = FakeLiveTransport()
    let http = FakeHttp()
    let viewModel: MatchViewModel

    init() {
      var keys = 0
      let store = MatchStore(
        settings: MatchSettings(member: "member-a", liveUrl: "http://sim.test:4000", voteUrl: "http://vote.test:4100"),
        liveTransport: live,
        http: http,
        scheduler: scheduler,
        monotonic: { 0 },
        newKey: { pollId in
          keys += 1
          return "member-a.\(pollId).key-\(keys)"
        }
      )
      viewModel = MatchViewModel(store: store)
    }

    /// Starts, answers GET /polls and /time, sends both snapshots and paints.
    func connect() {
      viewModel.start()
      http.flush()
      live.socket("ws://sim.test")?.send(Fixtures.snapshot())
      live.socket("ws://vote.test")?.send(Fixtures.emptyTallies)
      scheduler.paint()
    }

    func openPoll() {
      connect()
      live.socket("ws://sim.test")?.send(Fixtures.adBreakEnd)
      live.socket("ws://sim.test")?.send(Fixtures.pollOpen)
      scheduler.paint()
    }
  }

  func test_R02_theViewModelPublishesTheStoresStates_bannerUntilBothSocketsAreUp() {
    MainActor.assumeIsolated {
      let env = Env()
      XCTAssertTrue(env.viewModel.ui.connectionDown)
      XCTAssertEqual(env.viewModel.screen.banner, "Reconnecting...")
      env.connect()
      XCTAssertFalse(env.viewModel.ui.connectionDown)
      XCTAssertNil(env.viewModel.screen.banner)
      XCTAssertEqual(env.viewModel.screen.homeScore, "1")
      XCTAssertEqual(env.viewModel.screen.adOverlay, "Ad break. The match is back soon.")
    }
  }

  func test_R01_R11_whenThePollOpensTheScreenShowsItWithFocusOnTheFirstOptionAndAnAnnouncement() {
    MainActor.assumeIsolated {
      let env = Env()
      env.openPoll()
      let screen = env.viewModel.screen
      XCTAssertNil(screen.adOverlay)
      XCTAssertEqual(
        screen.poll?.rows.map(\.id), ["poll-option--option-a", "poll-option--option-b", "poll-option--option-c"])
      XCTAssertEqual(screen.focus, "poll-option--option-a")
      XCTAssertEqual(screen.announcement, "Poll open: Who will score next?")
    }
  }

  func test_R03_activatingAnOptionSendsOneVoteWithAnIdempotencyKeyAndShowsVoted() {
    MainActor.assumeIsolated {
      let env = Env()
      env.openPoll()
      env.viewModel.activate("poll-option--option-b")
      env.viewModel.activate("poll-option--option-b")
      XCTAssertEqual(env.viewModel.screen.poll?.voteStatus, "Vote sent")
      env.http.flush()
      XCTAssertEqual(env.viewModel.screen.poll?.voteStatus, "Voted")
      XCTAssertEqual(env.http.votes.count, 1)
      XCTAssertEqual(env.http.votes.first?.headers["Idempotency-Key"], "member-a.poll-1.key-1")
      XCTAssertEqual(env.http.votes.first?.url, "http://vote.test:4100/polls/poll-1/votes")
    }
  }

  func test_R11_afterCloseFocusIsOnPollDismissAndBackClosesTheResultsToFeedList() {
    MainActor.assumeIsolated {
      let env = Env()
      env.openPoll()
      env.viewModel.focusMoved("poll-option--option-b")
      XCTAssertEqual(env.viewModel.screen.focus, "poll-option--option-b")
      env.live.socket("ws://sim.test")?.send(Fixtures.pollClose)
      env.scheduler.paint()
      XCTAssertEqual(env.viewModel.screen.poll?.resultsLabel, "Results")
      XCTAssertEqual(env.viewModel.screen.focus, "poll-dismiss")
      XCTAssertTrue(env.viewModel.back())
      XCTAssertNil(env.viewModel.screen.poll)
      XCTAssertEqual(env.viewModel.screen.focus, "feed-list")
    }
  }

  func test_startTwiceStartsOnceAndStopClosesBothSockets() {
    MainActor.assumeIsolated {
      let env = Env()
      env.viewModel.start()
      env.viewModel.start()
      env.http.flush()
      XCTAssertEqual(env.live.sockets.count, 2)
      env.viewModel.stop()
      XCTAssertTrue(env.live.sockets.allSatisfy(\.closed))
    }
  }

  /// The real bridge: URLSession-style frames arrive on a background queue,
  /// MatchdayNet hops them to the main queue (the core thread), the store
  /// changes there, and the view model publishes on the main actor. If a
  /// state ever reached the view model off the main thread,
  /// MainActor.assumeIsolated in the view model would stop the test.
  func test_R01_framesFromABackgroundQueueReachTheViewModelOnTheMainActor() {
    // The test case object stays outside the main-actor closures (it is not Sendable).
    let connected = expectation(description: "connected state published")
    connected.assertForOverFulfill = false
    let viewModel = MainActor.assumeIsolated { () -> MatchViewModel in
      let thread = QueueThread(.main)
      let connections = [
        "ws://sim.test:4000/live": BackgroundConnection(frames: [Fixtures.snapshot(adActive: false)]),
        "ws://vote.test:4100/live": BackgroundConnection(frames: [Fixtures.emptyTallies]),
      ]
      let store = MatchStore(
        settings: MatchSettings(member: "member-a", liveUrl: "http://sim.test:4000", voteUrl: "http://vote.test:4100"),
        liveTransport: URLSessionLiveTransport(thread: thread) { url in
          connections[url.absoluteString] ?? BackgroundConnection(frames: [])
        },
        http: ImmediateHttp(thread: thread),
        scheduler: QueueScheduler(queue: .main, frames: QueueFrames(queue: .main)),
        monotonic: systemMonotonicMs,
        newKey: { _ in "key" }
      )
      let viewModel = MatchViewModel(store: store)
      observeUntilConnected(viewModel, connected)
      viewModel.start()
      return viewModel
    }
    // Spins the main run loop, so the main queue (the core thread) runs meanwhile.
    wait(for: [connected], timeout: 10)
    MainActor.assumeIsolated {
      XCTAssertFalse(viewModel.ui.connectionDown)
      XCTAssertEqual(viewModel.screen.homeName, "Lumen Bay Lanterns")
      viewModel.stop()
    }
  }
}

/// Fulfils [done] once the view model shows both connections up, re-arming
/// Observation tracking after every change (it fires once per registration).
@MainActor
private func observeUntilConnected(_ viewModel: MatchViewModel, _ done: XCTestExpectation) {
  if !viewModel.ui.connectionDown {
    done.fulfill()
    return
  }
  withObservationTracking {
    _ = viewModel.ui
  } onChange: {
    // onChange runs before the new value is stored; look again on the main actor.
    DispatchQueue.main.async {
      MainActor.assumeIsolated { observeUntilConnected(viewModel, done) }
    }
  }
}

/// HTTP that answers GET /polls and GET /time on the core thread at its next turn.
private final class ImmediateHttp: HttpTransport {
  private let thread: any CoreThread

  init(thread: any CoreThread) { self.thread = thread }

  func request(
    method: String,
    url: String,
    headers: [String: String],
    body: String?,
    completion: @escaping (Result<HttpResponse, any Error>) -> Void
  ) {
    let body = url.hasSuffix("/polls") ? Fixtures.polls : #"{"virtual_ms":0,"running":false,"mode":"manual"}"#
    let reply = CoreBound(completion)
    thread.post { reply.value(.success(HttpResponse(status: 200, body: body))) }
  }
}
