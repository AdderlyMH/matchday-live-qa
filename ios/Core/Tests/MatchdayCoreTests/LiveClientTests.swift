import XCTest

@testable import MatchdayCore

private let urlBase = "ws://sim.test:4000/live"

/// A LiveClient over a fake transport on virtual time.
private final class LiveEnv {
  let time = VirtualTime()
  let transport = FakeTransport()
  var batches: [LiveBatch] = []
  var statuses: [ConnectionStatus] = []
  var prepareCalls = 0
  /// What prepare answers (at the next `time.run()`); nil holds the answer until `releasePrepare`.
  var prepareAnswer: Bool? = true
  private var heldPrepare: [(Bool) -> Void] = []
  private(set) var client: LiveClient!

  init(withPrepare: Bool = true) {
    let prepare: LiveClient.Prepare? =
      withPrepare
      ? { [unowned self] done in
        prepareCalls += 1
        if let answer = prepareAnswer {
          time.post { done(answer) }
        } else {
          heldPrepare.append(done)
        }
      } : nil
    client = LiveClient(
      url: urlBase,
      transport: transport,
      scheduler: time,
      onBatch: { [unowned self] in batches.append($0) },
      onStatus: { [unowned self] in statuses.append($0) },
      prepare: prepare
    )
  }

  var sockets: [FakeSocket] { transport.sockets }

  func releasePrepare(_ ok: Bool) {
    let held = heldPrepare
    heldPrepare.removeAll()
    for done in held { time.post { done(ok) } }
  }

  /// Starts the client and lets prepare run, so the first socket exists.
  func start() -> FakeSocket {
    client.start()
    time.run()
    return transport.last()
  }

  /// Starts and answers the first socket with a snapshot, then forgets that batch.
  func connected(lastSeq: Int = 0, run: Int = 1) -> FakeSocket {
    let socket = start()
    socket.send(Msg.snapshot(snapshotJson(run: run, lastSeq: lastSeq)))
    time.paint()
    batches.removeAll()
    return socket
  }

  func seqs() -> [[Int]] { batches.map { $0.events.map(\.seq) } }
}

/// Port of android/core LiveClientTest: resume, reset, 4001, duplicates,
/// ordering, gap timeout, batching and backoff (R-01 to R-04, R-08).
final class LiveClientTests: XCTestCase {
  // MARK: first connection

  func test_R02_connectedIsReportedWithTheSnapshotBatchNotWhenTheMessageArrives() {
    let env = LiveEnv()
    let socket = env.start()
    socket.send(Msg.snapshot())
    XCTAssertEqual(env.statuses, [.connecting])
    env.time.paint()
    XCTAssertEqual(
      env.batches,
      [LiveBatch(snapshot: SnapshotUpdate(snapshot: snapshot(), reset: false), events: [], connected: true)]
    )
    XCTAssertEqual(env.statuses, [.connecting, .connected])
  }

  func test_R03_aDropBeforeTheSnapshotBatchIsDeliveredDoesNotReportConnected() {
    let env = LiveEnv()
    let socket = env.start()
    socket.send(Msg.snapshot())
    socket.drop(1006)
    env.time.paint()
    XCTAssertEqual(env.batches.count, 1)
    XCTAssertEqual(env.batches.first?.connected, false)
    XCTAssertEqual(env.statuses, [.connecting])
  }

  func test_R02_connectsWithoutSinceAfterPreparePollConfigsAndAppliesTheSnapshot() {
    let env = LiveEnv()
    let socket = env.start()
    XCTAssertEqual(env.prepareCalls, 1)
    XCTAssertEqual(socket.url, urlBase)
    socket.send(Msg.snapshot(snapshotJson(lastSeq: 4)))
    XCTAssertEqual(env.batches, [])  // nothing until the next frame
    env.time.paint()
    XCTAssertEqual(
      env.batches,
      [
        LiveBatch(
          snapshot: SnapshotUpdate(snapshot: snapshot(snapshotJson(lastSeq: 4)), reset: false),
          events: [],
          connected: true
        )
      ]
    )
    XCTAssertEqual(env.client.appliedSeq, 4)
    XCTAssertEqual(env.client.run, 1)
  }

  func test_R08_unknownMessagesGarbageAndEventsBeforeTheFirstMessageAreIgnored() {
    let env = LiveEnv()
    let socket = env.start()
    socket.send(Msg.event(adBreakEnd))
    socket.send("{not json")
    socket.send(#"{"type":"heartbeat"}"#)
    socket.send(Msg.snapshot())
    socket.send(#"{"type":"event","event":{"nonsense":true}}"#)
    env.time.paint()
    XCTAssertEqual(env.batches.count, 1)
    XCTAssertEqual(env.batches[0].events, [])
  }

  func test_withoutPrepareTheFirstSocketOpensAtOnce() {
    let env = LiveEnv(withPrepare: false)
    env.client.start()
    XCTAssertEqual(env.transport.last().url, urlBase)
    env.client.start()  // a second start does nothing
    XCTAssertEqual(env.sockets.count, 1)
  }

  // MARK: ordering (R-01, R-04)

  func test_R04_duplicatesAtOrBelowTheAppliedSeqAreDroppedAndDoNotOpenAGap() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(adBreakEnd))
    socket.send(Msg.event(adBreakEnd))
    socket.send(Msg.event(pollOpen))
    env.time.paint()
    socket.send(Msg.event(pollOpen))
    env.time.paint()
    XCTAssertEqual(env.seqs(), [[1, 2]])
    // A duplicate is not a gap: no gap timer, so no needless forced reconnect.
    XCTAssertEqual(env.time.pending, 0)
    env.time.advance(2000)
    XCTAssertFalse(socket.closedByClient)
  }

  func test_R04_aDuplicateOfAnEventStillWaitingInTheBufferIsDropped() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(goal(3, "home")))
    socket.send(Msg.event(goal(3, "home")))
    socket.send(Msg.event(adBreakEnd))
    socket.send(Msg.event(pollOpen))
    env.time.paint()
    XCTAssertEqual(env.seqs(), [[1, 2, 3]])
  }

  func test_R01_R04_eventsArrivingOutOfOrderAreAppliedInSeqOrderInOneBatch() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(pollOpen))  // seq 2 first: buffered
    XCTAssertEqual(env.time.pendingFrames, 0)
    socket.send(Msg.event(adBreakEnd))  // seq 1 fills the gap
    env.time.paint()
    XCTAssertEqual(env.seqs(), [[1, 2]])
  }

  func test_R01_aBurstOfMessagesIsDeliveredAsOneBatchInOneFrame() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(adBreakEnd))
    socket.send(Msg.event(pollOpen))
    socket.send(Msg.event(goal(3, "home")))
    XCTAssertEqual(env.time.pendingFrames, 1)
    XCTAssertEqual(env.time.paint(), 1)
    XCTAssertEqual(env.seqs(), [[1, 2, 3]])
  }

  func test_R04_aGapThatIsFilledInTimeCancelsTheGapTimer() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(goal(3, "home")))
    XCTAssertEqual(env.time.delays, [2000])
    socket.send(Msg.event(pollOpen))
    XCTAssertEqual(env.time.pending, 1)
    socket.send(Msg.event(adBreakEnd))
    XCTAssertEqual(env.time.pending, 0)
  }

  func test_R04_aGapOpenFor2000msForcesAReconnectWithSinceAndTheReplayFillsIt() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(adBreakEnd))
    socket.send(Msg.event(goal(3, "home")))  // seq 2 is missing
    env.time.paint()
    XCTAssertEqual(env.seqs(), [[1]])
    env.time.advance(1999)  // the rule is 2000 ms, written out: a changed constant must fail this test
    XCTAssertEqual(env.sockets.count, 1)
    env.time.advance(1)
    XCTAssertTrue(socket.closedByClient)
    let resumed = env.transport.last()
    XCTAssertEqual(env.sockets.count, 2)
    XCTAssertEqual(resumed.query, ["since": "1", "run": "1"])
    XCTAssertEqual(env.statuses.last, .connected)  // a deliberate reconnect does not show the banner
    resumed.send(Msg.resumed(1))
    resumed.send(Msg.event(pollOpen))
    resumed.send(Msg.event(goal(3, "home")))
    env.time.paint()
    XCTAssertEqual(env.seqs(), [[1], [2, 3]])
  }

  // MARK: reconnect rules

  /// R-02 across a live-sim restart (docs/adr/0014): a wall-clock run id is sent
  /// back exactly, and the new process's reset snapshot replaces it.
  func test_R02_acrossALiveSimRestartTheRunIdIsSentBackExactlyAndTheResetSnapshotReplacesIt() {
    let env = LiveEnv()
    let socket = env.connected(lastSeq: 3, run: 1_797_000_000_000)
    socket.drop(1006)  // the old live-sim process is gone
    env.time.advance(250)
    let next = env.transport.last()
    XCTAssertEqual(next.query, ["since": "3", "run": "1797000000000"])
    next.send(Msg.snapshot(snapshotJson(run: 1_797_000_005_000, lastSeq: 7), reset: true))
    env.time.paint()
    XCTAssertEqual(env.batches.last?.snapshot?.reset, true)
    XCTAssertEqual(env.client.run, 1_797_000_005_000)
  }

  /// SYNC-002 (R-03, R-04): after a drop the client resumes with since and run,
  /// keeps its state and applies only the missed events.
  func test_SYNC_002_afterADropItReconnectsWithSinceAndRunAndKeepsStateOnResumed() {
    let env = LiveEnv()
    let socket = env.connected(lastSeq: 0, run: 2)
    socket.send(Msg.event(adBreakEnd))
    socket.send(Msg.event(pollOpen))
    env.time.paint()
    socket.drop(1006)
    XCTAssertEqual(env.statuses.last, .reconnecting)
    XCTAssertEqual(env.time.delays, [250])
    env.time.advance(250)
    let next = env.transport.last()
    XCTAssertEqual(next.query, ["since": "2", "run": "2"])
    XCTAssertEqual(env.prepareCalls, 1)  // only fresh connections fetch configs
    next.send(Msg.resumed(2, run: 2))
    next.send(Msg.event(goal(3, "away")))
    env.time.paint()
    XCTAssertEqual(env.batches.last, LiveBatch(snapshot: nil, events: [goal(3, "away")]))
    XCTAssertEqual(env.statuses.last, .connected)
  }

  func test_R03_eventsAcceptedButNotPaintedWhenTheSocketDropsAreStillAppliedAndSinceCountsThem() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(adBreakEnd))
    socket.drop(1006)
    env.time.advance(250)
    XCTAssertEqual(env.transport.last().query["since"], "1")
    env.time.paint()
    XCTAssertEqual(env.seqs(), [[1]])
  }

  func test_R02_closeCode4001NewRunReconnectsAtOnceWithoutSinceAfterFetchingConfigsAgain() {
    let env = LiveEnv()
    let socket = env.connected(lastSeq: 5)
    socket.drop(LiveClient.closeNewRun)
    XCTAssertEqual(LiveClient.closeNewRun, 4001)
    XCTAssertEqual(env.time.delays, [0])
    XCTAssertEqual(env.statuses.last, .reconnecting)
    env.time.run()
    XCTAssertEqual(env.sockets.count, 2)
    XCTAssertEqual(env.transport.last().url, urlBase)
    XCTAssertEqual(env.prepareCalls, 2)
  }

  func test_R02_aSnapshotDropsEventsAcceptedEarlierInTheSameFrame() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(adBreakEnd))  // run 1, not painted yet
    socket.drop(LiveClient.closeNewRun)
    env.time.run()
    let next = env.transport.last()
    next.send(Msg.snapshot(snapshotJson(run: 2)))
    next.send(Msg.event(adBreakEnd))  // seq 1 of run 2
    env.time.paint()
    XCTAssertEqual(env.batches.count, 1)
    XCTAssertEqual(env.batches[0].snapshot?.snapshot.run, 2)
    XCTAssertEqual(env.seqs(), [[1]])
  }

  func test_R02_aResetSnapshotIsPassedOnWithResetSetAndTheAppliedSeqRestarts() {
    let env = LiveEnv()
    let socket = env.connected(lastSeq: 3)
    socket.drop(1006)
    env.time.advance(250)
    env.transport.last().send(Msg.snapshot(snapshotJson(run: 2, lastSeq: 0), reset: true))
    env.time.paint()
    XCTAssertEqual(env.batches.last?.snapshot?.reset, true)
    XCTAssertEqual(env.client.appliedSeq, 0)
    XCTAssertEqual(env.client.run, 2)
  }

  func test_R02_aResumedForAnotherRunIsNotTrusted_itReconnectsWithoutSince() {
    let env = LiveEnv()
    let socket = env.connected(lastSeq: 3, run: 1)
    socket.drop(1006)
    env.time.advance(250)
    let next = env.transport.last()
    next.send(Msg.resumed(3, run: 9))
    XCTAssertTrue(next.closedByClient)
    env.time.run()
    XCTAssertEqual(env.sockets.count, 3)
    XCTAssertEqual(env.transport.last().url, urlBase)
  }

  func test_R04_replayedEventsAtOrBelowSinceAfterAResumeAreDropped() {
    let env = LiveEnv()
    let socket = env.connected(lastSeq: 2)
    socket.drop(1006)
    env.time.advance(250)
    let next = env.transport.last()
    next.send(Msg.resumed(2))
    next.send(Msg.event(pollOpen))
    next.send(Msg.event(goal(3, "home")))
    env.time.paint()
    XCTAssertEqual(env.seqs(), [[3]])
  }

  func test_backoffIs250msDoublingUpTo5sWhileAttemptsFailAndResetsAfterASuccess() {
    let env = LiveEnv()
    var socket = env.start()
    socket.send(Msg.snapshot())
    for _ in 0..<8 {
      socket.drop(1006)
      env.time.advance(10_000)
      socket = env.transport.last()
    }
    XCTAssertEqual(env.time.history, [250, 500, 1000, 2000, 4000, 5000, 5000, 5000])
    socket.send(Msg.resumed(0))
    socket.drop(1006)
    XCTAssertEqual(env.time.history.last, 250)
  }

  func test_aFailedPrepareLiveSimUnreachableCountsAsAFailedAttemptAndIsRetried() {
    let env = LiveEnv()
    env.prepareAnswer = false
    env.client.start()
    env.time.run()
    XCTAssertEqual(env.sockets.count, 0)
    XCTAssertEqual(env.time.delays, [250])
    XCTAssertEqual(env.statuses, [.connecting])
    env.prepareAnswer = true
    env.time.advance(250)
    XCTAssertEqual(env.sockets.count, 1)
    XCTAssertEqual(env.prepareCalls, 2)
  }

  func test_stopClosesTheSocketCancelsTimersAndNeverReconnects() {
    let env = LiveEnv()
    let socket = env.connected()
    socket.send(Msg.event(goal(3, "home")))  // gap timer
    socket.send(Msg.event(adBreakEnd))  // frame
    let seen = env.statuses.count
    env.client.stop()
    XCTAssertTrue(socket.closedByClient)
    XCTAssertEqual(env.time.pending, 0)
    XCTAssertEqual(env.time.pendingFrames, 0)
    env.time.advance(60_000)
    XCTAssertEqual(env.sockets.count, 1)
    XCTAssertEqual(env.statuses.count, seen)
  }

  func test_stopWhilePrepareIsStillRunningMakesNoSocket() {
    let env = LiveEnv()
    env.prepareAnswer = nil
    env.client.start()
    env.time.run()
    env.client.stop()
    env.releasePrepare(true)
    env.time.run()
    XCTAssertEqual(env.sockets.count, 0)
  }

  func test_aSocketClosedAfterStopIsIgnored() {
    let env = LiveEnv()
    let socket = env.connected()
    env.client.stop()
    let seen = env.statuses.count
    socket.drop(1006)  // already closed by the client: nothing happens
    env.time.advance(10_000)
    XCTAssertEqual(env.statuses.count, seen)
    XCTAssertEqual(env.sockets.count, 1)
  }

  // Swift only: a prepare answer that arrives after a restart belongs to the
  // old attempt and must not open a second socket.
  func test_aPrepareAnswerFromBeforeAStopAndRestartIsIgnored() {
    let env = LiveEnv()
    env.prepareAnswer = nil
    env.client.start()
    env.client.stop()
    env.prepareAnswer = true
    env.client.start()
    env.releasePrepare(true)  // the first, stale answer
    env.time.run()
    XCTAssertEqual(env.sockets.count, 1)
    XCTAssertEqual(env.prepareCalls, 2)
  }
}
