import MatchdayCore
import SwiftUI

/// Team names, score, clock and period. Text styles, so Dynamic Type scales them.
struct ScoreBarView: View {
  let model: ScreenModel

  var body: some View {
    HStack(alignment: .center, spacing: 16) {
      VStack(alignment: .leading, spacing: 2) {
        Text(model.homeName)
        Text(model.awayName)
      }
      .font(.body)
      .frame(maxWidth: .infinity, alignment: .leading)
      VStack(alignment: .trailing, spacing: 2) {
        Text(model.homeScore)
          .accessibilityIdentifier(ElementIds.scoreHome)
        Text(model.awayScore)
          .accessibilityIdentifier(ElementIds.scoreAway)
      }
      .font(.title3.bold())
      VStack(alignment: .trailing, spacing: 2) {
        Text(model.clock)
          .font(.body.monospacedDigit())
          .accessibilityIdentifier(ElementIds.matchClock)
        Text(model.period)
          .font(.callout)
          .foregroundStyle(Color(Palette.textMuted))
          .accessibilityIdentifier(ElementIds.matchPeriod)
      }
    }
    .foregroundStyle(Color(Palette.text))
    .padding(12)
    .background(Color(Palette.surface), in: RoundedRectangle(cornerRadius: 12))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(ElementIds.scoreBar)
  }
}

/// The 16:9 video area with player-state and, during an ad break, the ad overlay.
struct PlayerView: View {
  let model: ScreenModel

  var body: some View {
    ZStack(alignment: .topLeading) {
      RoundedRectangle(cornerRadius: 12)
        .fill(Color(Palette.player))
      Text("Live match")
        .font(.title3)
        .foregroundStyle(Color(Palette.text))
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      Text(model.playerState)
        .font(.callout)
        .foregroundStyle(Color(Palette.textMuted))
        .padding(12)
        .accessibilityIdentifier(ElementIds.playerState)
      if let text = model.adOverlay {
        ZStack {
          RoundedRectangle(cornerRadius: 12)
            .fill(Color(Palette.accent))
          Text(text)
            .font(.title3.bold())
            .foregroundStyle(Color(Palette.onAccent))
            .multilineTextAlignment(.center)
            .padding(16)
        }
        // One element: its text is its label, and it keeps the ad-overlay id.
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(ElementIds.adOverlay)
      }
    }
    .frame(maxWidth: .infinity)
    .aspectRatio(16 / 9, contentMode: .fit)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(ElementIds.playerSurface)
  }
}
