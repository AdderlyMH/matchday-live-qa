import MatchdayCore
import SwiftUI

/// Team names, score, clock and period. Text styles, so Dynamic Type scales
/// them. At accessibility sizes (MatchScreenLayout) the three columns stack
/// and the names and the period wrap; the order of the elements, and so the
/// VoiceOver order, is the same in both arrangements.
struct ScoreBarView: View {
  let model: ScreenModel
  var layout: MatchScreenLayout = .standard

  var body: some View {
    columns
      .foregroundStyle(Color(Palette.text))
      .padding(12)
      .background(Color(Palette.surface), in: RoundedRectangle(cornerRadius: 12))
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier(ElementIds.scoreBar)
  }

  @ViewBuilder private var columns: some View {
    switch layout.scoreBar {
    case .row:
      HStack(alignment: .center, spacing: 16) {
        names
        scores
        clockAndPeriod
      }
    case .stacked:
      VStack(alignment: .leading, spacing: 8) {
        names
        scores
        clockAndPeriod
      }
    }
  }

  private var names: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(model.homeName)
        .wrapsWhen(layout.wrapsLongText)
      Text(model.awayName)
        .wrapsWhen(layout.wrapsLongText)
    }
    .font(.body)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var scores: some View {
    VStack(alignment: .trailing, spacing: 2) {
      Text(model.homeScore)
        .accessibilityIdentifier(ElementIds.scoreHome)
      Text(model.awayScore)
        .accessibilityIdentifier(ElementIds.scoreAway)
    }
    .font(.title3.bold())
  }

  private var clockAndPeriod: some View {
    VStack(alignment: .trailing, spacing: 2) {
      Text(model.clock)
        .font(.body.monospacedDigit())
        .accessibilityIdentifier(ElementIds.matchClock)
      Text(model.period)
        .font(.callout)
        .foregroundStyle(Color(Palette.textMuted))
        .wrapsWhen(layout.wrapsLongText)
        .accessibilityIdentifier(ElementIds.matchPeriod)
    }
  }
}

/// The 16:9 video area with player-state and, during an ad break, the ad
/// overlay. At accessibility sizes the box is at least 16:9 and grows to fit
/// the overlay's text (MatchScreenLayout.playerHeight) instead of clipping it.
struct PlayerView: View {
  let model: ScreenModel
  var layout: MatchScreenLayout = .standard

  var body: some View {
    switch layout.player {
    case .fixed16by9:
      content
        .frame(maxWidth: .infinity)
        .aspectRatio(16 / 9, contentMode: .fit)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ElementIds.playerSurface)
    case .growsToFitText:
      GrowingPlayerLayout(layout: layout) { content }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ElementIds.playerSurface)
    }
  }

  private var content: some View {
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
            .wrapsWhen(layout.wrapsLongText)
            .padding(16)
        }
        // One element: its text is its label, and it keeps the ad-overlay id.
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(ElementIds.adOverlay)
      }
    }
  }
}

/// The player at accessibility sizes: the proposed width, and the height
/// MatchScreenLayout gives for what the content needs at that width.
struct GrowingPlayerLayout: Layout {
  let layout: MatchScreenLayout

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let content = subviews.first else { return .zero }
    let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? content.sizeThatFits(.unspecified).width
    let needed = content.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
    return CGSize(width: width, height: CGFloat(layout.playerHeight(width: Double(width), textHeight: Double(needed))))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(bounds.size))
  }
}

extension View {
  /// At accessibility sizes (MatchScreenLayout.wrapsLongText): the text takes
  /// as many lines as it needs instead of being truncated. Otherwise unchanged.
  @ViewBuilder
  func wrapsWhen(_ wraps: Bool) -> some View {
    if wraps {
      fixedSize(horizontal: false, vertical: true)
    } else {
      self
    }
  }
}
