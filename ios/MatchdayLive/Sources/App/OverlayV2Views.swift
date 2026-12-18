import MatchdayCore
import SwiftUI

// Overlay v2's views (phase 7B, R-07, docs/adr/0015; android
// ui/overlay/v2/LayeredOverlay.kt): the connection notice, the ad cover and
// the poll card, drawn when the screen model says overlay v2. Which layer is
// up is decided once, in OverlayModel (Sources/Model/OverlayModelV2.swift):
// the ad cover over everything, so the two are never drawn together. Same
// shared ids, texts, accessibility labels, traits and focus bindings as v1,
// so VoiceOver and XCUITest see the same elements; the only difference
// allowed is the debug hook testhook-overlay (AD-004).

/// "Reconnecting..." while a connection is down.
struct ConnectionNotice: View {
  let text: String

  var body: some View {
    Text(text)
      .font(.body)
      .foregroundStyle(Color(Palette.text))
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(12)
      .background(Color(Palette.banner), in: RoundedRectangle(cornerRadius: 12))
      .accessibilityIdentifier(ElementIds.connectionBanner)
  }
}

/// The ad break's cover over the player: one element whose label is its text.
struct AdCover: View {
  let text: String
  var layout: MatchScreenLayout = .standard

  var body: some View {
    // A shape and its text combined into one element, as v1: the same element type for XCUITest.
    ZStack {
      RoundedRectangle(cornerRadius: 12)
        .fill(Color(Palette.accent))
      Text(text)
        .font(.title3.bold())
        .foregroundStyle(Color(Palette.onAccent))
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: layout.wrapsLongText)
        .padding(16)
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier(ElementIds.adOverlay)
  }
}

/// The poll card inside its own ScrollView (it scrolls only when PollFeedLayout gives it less than it needs).
struct ScrollingPollCard: View {
  let poll: PollPanelModel
  var layout: MatchScreenLayout = .standard
  let focus: AccessibilityFocusState<String?>.Binding
  let onActivate: @MainActor (String) -> Void

  var body: some View {
    ScrollView(.vertical) {
      PollCard(poll: poll, layout: layout, focus: focus, onActivate: onActivate)
    }
    .scrollBounceBehavior(.basedOnSize)
  }
}

/// The question with the countdown or the Results label, a choice per option, the vote status, the close button.
struct PollCard: View {
  let poll: PollPanelModel
  var layout: MatchScreenLayout = .standard
  let focus: AccessibilityFocusState<String?>.Binding
  let onActivate: @MainActor (String) -> Void

  private let minTarget = CGFloat(MatchScreenMetrics.standard.touchTarget)

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      headline
      ForEach(poll.rows) { row in
        ChoiceRow(row: row, focus: focus, onActivate: onActivate)
      }
      Text(poll.voteStatus)
        .font(.body)
        .accessibilityIdentifier(ElementIds.pollVoteStatus)
      if let close = poll.dismissText {
        CardButton(id: ElementIds.pollDismiss, text: close, chosen: false, minHeight: minTarget, focus: focus) {
          onActivate(ElementIds.pollDismiss)
        }
      }
    }
    .foregroundStyle(Color(Palette.text))
    .padding(12)
    .background(Color(Palette.surface), in: RoundedRectangle(cornerRadius: 12))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(ElementIds.pollPanel)
  }

  private var headline: some View {
    let arrangement =
      layout.pollHeader == .row
      ? AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
      : AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
    return arrangement {
      Text(poll.question)
        .font(.title3.bold())
        .fixedSize(horizontal: false, vertical: layout.wrapsLongText)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(ElementIds.pollQuestion)
      if let countdown = poll.countdown {
        Text(countdown)
          .font(.body.monospacedDigit())
          .accessibilityIdentifier(ElementIds.pollCountdown)
      }
      if let results = poll.resultsLabel {
        Text(results)
          .font(.body)
          .foregroundStyle(Color(Palette.accent))
          .accessibilityIdentifier(ElementIds.pollResultsLabel)
      }
    }
  }
}

/// One option: a button while the poll is open, a result row after it closed; its count beside it.
struct ChoiceRow: View {
  let row: OptionRow
  let focus: AccessibilityFocusState<String?>.Binding
  let onActivate: @MainActor (String) -> Void

  private let minTarget = CGFloat(MatchScreenMetrics.standard.touchTarget)

  var body: some View {
    HStack(spacing: 12) {
      if row.selectable {
        CardButton(id: row.id, text: row.buttonText, chosen: row.chosen, minHeight: minTarget, focus: focus) {
          onActivate(row.id)
        }
      } else {
        Text(row.buttonText)
          .font(.body)
          .frame(maxWidth: .infinity, minHeight: minTarget, alignment: .leading)
          .padding(.horizontal, 16)
          .background(Color(row.chosen ? Palette.chosen : Palette.background), in: RoundedRectangle(cornerRadius: 12))
          .accessibilityIdentifier(row.id)
      }
      VStack(alignment: .trailing, spacing: 2) {
        Text(row.countText)
          .font(.body.monospacedDigit())
          .accessibilityIdentifier(row.countId)
        Text(row.percentText)
          .font(.footnote)
          .foregroundStyle(Color(Palette.textMuted))
      }
      .frame(minWidth: 56, alignment: .trailing)
    }
  }
}

/// A button whose accessible name is its visible text (WCAG 2.5.3), bound to VoiceOver focus by its shared id.
struct CardButton: View {
  let id: String
  let text: String
  let chosen: Bool
  let minHeight: CGFloat
  let focus: AccessibilityFocusState<String?>.Binding
  let action: @MainActor () -> Void

  var body: some View {
    Button {
      action()
    } label: {
      Text(text)
        .font(.body.weight(.semibold))
        .frame(maxWidth: .infinity, minHeight: minHeight, alignment: id == ElementIds.pollDismiss ? .center : .leading)
        .padding(.horizontal, id == ElementIds.pollDismiss ? 0 : 16)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .foregroundStyle(Color(chosen ? Palette.text : Palette.onAccent))
    .background(Color(chosen ? Palette.chosen : Palette.accent), in: RoundedRectangle(cornerRadius: 12))
    .accessibilityIdentifier(id)
    .accessibilityFocused(focus, equals: id)
  }
}
