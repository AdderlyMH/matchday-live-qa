import MatchdayCore
import SwiftUI
import UIKit

/// The match feed, newest first. A plain VStack (at most 50 rows, FEED_LIMIT),
/// not a lazy one, so every feed item exists for XCUITest without scrolling.
struct FeedView: View {
  let model: ScreenModel
  let focus: AccessibilityFocusState<String?>.Binding

  var body: some View {
    ScrollView(.vertical) {
      VStack(alignment: .leading, spacing: 4) {
        if model.feed.isEmpty {
          Text(model.feedEmptyText)
            .font(.body)
            .foregroundStyle(Color(Palette.textMuted))
            .padding(12)
        }
        ForEach(model.feed) { row in
          Text(row.text)
            .font(.body)
            .foregroundStyle(Color(Palette.text))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .accessibilityIdentifier(row.id)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .background(Color(Palette.surface), in: RoundedRectangle(cornerRadius: 12))
    .accessibilityElement(children: .contain)
    .accessibilityLabel(ScreenModel.feedTitle)
    .accessibilityIdentifier(ElementIds.feedList)
    .accessibilityFocused(focus, equals: ElementIds.feedList)
  }
}

/// "Reconnecting..." while a connection is down (announced politely when it appears).
struct ConnectionBanner: View {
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

/// The `announcer` (android: a 1 dp polite live region): goals and a poll
/// opening. Visually hidden (1 pt, clipped) but in the accessibility tree with
/// its text, so XCUITest reads it by id; hidden from VoiceOver while empty, so
/// VoiceOver never lands on an empty element. VoiceOver hears the text through
/// `post`, a queued (polite) announcement.
struct Announcer: View {
  let text: String

  var body: some View {
    Text(text)
      .font(.system(size: 1))
      .foregroundStyle(Color(Palette.background))
      .frame(width: 1, height: 1)
      .clipped()
      .accessibilityIdentifier(ElementIds.announcer)
      .accessibilityHidden(text.isEmpty)
  }

  /// Queued after what VoiceOver is saying, not interrupting it (polite).
  @MainActor
  static func post(_ text: String) {
    guard !text.isEmpty else { return }
    let polite = NSAttributedString(string: text, attributes: [.accessibilitySpeechQueueAnnouncement: true])
    UIAccessibility.post(notification: .announcement, argument: polite)
  }
}
