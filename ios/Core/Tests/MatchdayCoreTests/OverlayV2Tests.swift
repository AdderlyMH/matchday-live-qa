import XCTest

@testable import MatchdayCore

// R-07 (docs/adr/0015, phase 7B; port of android/core OverlayV2Test): overlay
// v2 behind overlay.v2. The flag is read from the game state on every
// derivation (never cached), and v2's own derivation of the overlay (one
// layer decision, its own poll rule, its own player-state table) gives
// exactly the screen v1 gives.

private func overlayFlag(_ seq: Int, _ enabled: JSONValue) -> LiveEvent {
  event(seq, "flag_change", ["name": .string(overlayV2Flag), "enabled": enabled])
}

private func gameFrom(_ flags: [String: JSONValue], _ events: LiveEvent...) -> GameState {
  var state = reduceGame(.initial, .applyPollConfigs([poll1]))
  state = reduceGame(state, .applySnapshot(snapshot(snapshotJson(flags: flags)), reset: false))
  return reduceGame(state, .applyEvents(events))
}

private func withOverlay(_ game: GameState, _ v2: Bool) -> GameState {
  var copy = game
  copy.flags[overlayV2Flag] = v2
  return copy
}

private let pollsOn: [String: JSONValue] = ["polls.enabled": true]

final class OverlayFlagTests: XCTestCase {
  func test_R07_overlayVersionIs2OnlyWhenOverlayV2IsExactlyTrue() {
    XCTAssertEqual(overlayVersion([:]), 1)
    XCTAssertEqual(overlayVersion([overlayV2Flag: false]), 1)
    XCTAssertEqual(overlayVersion([overlayV2Flag: true]), 2)
    XCTAssertEqual(overlayVersion(["overlay.v3": true, "polls.enabled": true]), 1, "another flag")
  }

  func test_R07_aMalformedFlagValueInTheSnapshotMeansV1() {
    let values: [JSONValue] = [.string("true"), .int(1), .null, .object(["on": true]), .array([true])]
    for value in values {
      let game = gameFrom(["polls.enabled": true, overlayV2Flag: value])
      XCTAssertEqual(buildUiState(ViewInput(game: game)).overlayVersion, 1, "overlay.v2 = \(value)")
    }
  }

  func test_R06_theFlagIsReadFromTheSnapshotAndEveryFlagChangeNeverCached() {
    let off = gameFrom(["polls.enabled": true, overlayV2Flag: false])
    XCTAssertEqual(buildUiState(ViewInput(game: off)).overlayVersion, 1)
    let on = reduceGame(off, .applyEvents([overlayFlag(1, true)]))
    XCTAssertEqual(buildUiState(ViewInput(game: on)).overlayVersion, 2)
    let back = reduceGame(on, .applyEvents([overlayFlag(2, false)]))
    XCTAssertEqual(buildUiState(ViewInput(game: back)).overlayVersion, 1, "the kill switch")
    let malformed = reduceGame(on, .applyEvents([overlayFlag(3, .string("false"))]))
    XCTAssertEqual(buildUiState(ViewInput(game: malformed)).overlayVersion, 2, "a non-boolean flag_change is ignored")
    let reconnect = reduceGame(on, .applySnapshot(snapshot(snapshotJson(lastSeq: 3)), reset: false))
    XCTAssertEqual(buildUiState(ViewInput(game: reconnect)).overlayVersion, 1, "a snapshot without the flag")
  }
}

final class OverlayParityTests: XCTestCase {
  /// Every combination of what the overlay depends on, as v1 sees it.
  private func inputs() -> [ViewInput] {
    var noConfig = gameFrom(pollsOn, adBreakEnd, pollOpen)
    noConfig.pollConfigs = [:]
    let games = [
      gameFrom(pollsOn),
      gameFrom(pollsOn, pollOpen),
      gameFrom(pollsOn, adBreakEnd),
      gameFrom(pollsOn, adBreakEnd, pollOpen),
      gameFrom(pollsOn, pollOpen, adBreakEnd),
      gameFrom(pollsOn, adBreakEnd, pollOpen, pollClose),
      gameFrom(pollsOn, pollOpen, pollClose),
      gameFrom(pollsOn, adBreakEnd, pollOpen, flagOff(3)),
      noConfig,
      GameState.initial,
    ]
    let tallies: [TallyState] = [
      [:],
      [
        "poll-1": PollTally(
          pollId: "poll-1", state: "open", counts: ["option-a": 1, "option-b": 2], total: 3, version: 7)
      ],
      [
        "poll-1": PollTally(
          pollId: "poll-1", state: "open", counts: ["option-a": 1, "option-c": 1], total: 2, version: 2)
      ],
    ]
    let votes: [[String: VoteStatus]] = [
      [:],
      ["poll-1": .sending(optionId: "option-b", attempt: 1)],
      ["poll-1": .voted(optionId: "option-c")],
      ["poll-1": .alreadyVoted(optionId: "option-a")],
      ["poll-1": .alreadyVoted(optionId: "option-z")],
      ["poll-1": .pollClosed(optionId: "option-a")],
    ]
    var out: [ViewInput] = []
    for game in games {
      for tally in tallies {
        for vote in votes {
          for dismissed: Set<String> in [[], ["poll-1"]] {
            for live: ConnectionStatus in [.connected, .reconnecting] {
              for now: Int? in [nil, 0, 2_000, 29_999, 45_000] {
                out.append(
                  ViewInput(
                    game: game, tallies: tally, votes: vote, dismissed: dismissed,
                    liveStatus: live, voteStatus: .connected, serverNowMs: now))
              }
            }
          }
        }
      }
    }
    return out
  }

  func test_R07_v1AndV2GiveTheSameScreenForEveryOverlayState() {
    let all = inputs()
    XCTAssertGreaterThan(all.count, 3000)
    for input in all {
      var v1Input = input
      v1Input.game = withOverlay(input.game, false)
      var v2Input = input
      v2Input.game = withOverlay(input.game, true)
      let v1 = buildUiState(v1Input)
      var v2 = buildUiState(v2Input)
      XCTAssertEqual(v1.overlayVersion, 1)
      XCTAssertEqual(v2.overlayVersion, 2)
      v2.overlayVersion = 1
      XCTAssertEqual(v1, v2, "v1 and v2 differ for \(input)")
    }
  }

  func test_R01_v2NeverPutsUpTheAdCoverAndThePollCardTogether() {
    for input in inputs() {
      var v2Input = input
      v2Input.game = withOverlay(input.game, true)
      let v2 = buildUiState(v2Input)
      XCTAssertFalse(v2.adVisible && v2.poll != nil, "both layers up for \(input)")
      XCTAssertEqual(v2.playerState, v2.adVisible ? playerAd : playerPlaying)
    }
  }

  func test_R07_v2PercentagesRoundHalfUpLikeV1() {
    let base = gameFrom(["polls.enabled": true, overlayV2Flag: true], adBreakEnd, pollOpen)
    for total in 1...40 {
      for count in 0...total {
        let tally: TallyState = [
          "poll-1": PollTally(pollId: "poll-1", state: "open", counts: ["option-a": count], total: total, version: 1)
        ]
        let v2 = buildUiState(ViewInput(game: base, tallies: tally)).poll?.options.first
        let v1 = buildUiState(ViewInput(game: withOverlay(base, false), tallies: tally)).poll?.options.first
        XCTAssertEqual(v1?.percent, v2?.percent, "\(count) of \(total)")
      }
    }
  }

  func test_R07_theLayerDecisionAdCoverOverEverythingThenThePollCard() {
    let poll = buildUiState(ViewInput(game: gameFrom(pollsOn, adBreakEnd, pollOpen))).poll!
    XCTAssertEqual(topLayer(adBreakActive: true, poll: poll), .adCover)
    XCTAssertEqual(topLayer(adBreakActive: false, poll: poll), .pollCard(poll))
    XCTAssertEqual(topLayer(adBreakActive: false, poll: nil), .none)
    XCTAssertEqual(topLayer(adBreakActive: true, poll: nil), .adCover)
  }
}
