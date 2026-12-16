import MatchdayCore
import SwiftUI

/// The poll: question, countdown or the Results label, one row per option,
/// the vote status and, after close, the dismiss button.
struct PollPanelView: View {
  let poll: PollPanelModel
  let focus: AccessibilityFocusState<String?>.Binding
  let onActivate: @MainActor (String) -> Void

  private let touchTarget = CGFloat(MatchScreenMetrics.standard.touchTarget)

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(poll.question)
          .font(.title3.bold())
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
      ForEach(poll.rows) { row in
        OptionRowView(row: row, focus: focus, onActivate: onActivate)
      }
      Text(poll.voteStatus)
        .font(.body)
        .accessibilityIdentifier(ElementIds.pollVoteStatus)
      if let dismiss = poll.dismissText {
        Button {
          onActivate(ElementIds.pollDismiss)
        } label: {
          Text(dismiss)
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: touchTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color(Palette.onAccent))
        .background(Color(Palette.accent), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityIdentifier(ElementIds.pollDismiss)
        .accessibilityFocused(focus, equals: ElementIds.pollDismiss)
      }
    }
    .foregroundStyle(Color(Palette.text))
    .padding(12)
    .background(Color(Palette.surface), in: RoundedRectangle(cornerRadius: 12))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(ElementIds.pollPanel)
  }
}

/// One option: a button while the poll is open (its accessible name is its
/// visible text, WCAG 2.5.3), a result row after close. The count sits next
/// to it, as its own element with its own id.
struct OptionRowView: View {
  let row: OptionRow
  let focus: AccessibilityFocusState<String?>.Binding
  let onActivate: @MainActor (String) -> Void

  private let touchTarget = CGFloat(MatchScreenMetrics.standard.touchTarget)

  var body: some View {
    HStack(spacing: 12) {
      if row.selectable {
        Button {
          onActivate(row.id)
        } label: {
          Text(row.buttonText)
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: touchTarget, alignment: .leading)
            .padding(.horizontal, 16)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color(row.chosen ? Palette.text : Palette.onAccent))
        .background(Color(row.chosen ? Palette.chosen : Palette.accent), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityIdentifier(row.id)
        .accessibilityFocused(focus, equals: row.id)
      } else {
        Text(row.buttonText)
          .font(.body)
          .frame(maxWidth: .infinity, minHeight: touchTarget, alignment: .leading)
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
