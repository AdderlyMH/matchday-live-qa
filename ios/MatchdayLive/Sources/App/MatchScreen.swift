import MatchdayCore
import SwiftUI
import UIKit

/// The match screen (android/app MatchScreen): banner, score bar, player with
/// the ad overlay, the poll panel above the feed, and the hidden announcer.
/// It only draws `viewModel.screen`; every rule lives in the core and in
/// ScreenModel.
///
/// Accessibility identifiers: `app-root` and the other containers use
/// `.accessibilityElement(children: .contain)`, so they are found by id AND
/// their children keep their own ids (`.combine` would merge the children into
/// one element and hide their ids from XCUITest). Only `ad-overlay` combines:
/// its one text is its content.
struct MatchScreen: View {
  let viewModel: MatchViewModel

  /// VoiceOver focus, by shared element id (FocusPlan's target).
  @AccessibilityFocusState private var focused: String?
  /// One full feed row; grows with Dynamic Type (the small-screen rule, R-11).
  @ScaledMetric(relativeTo: .body) private var feedRow: CGFloat = CGFloat(MatchScreenMetrics.standard.feedRow)

  private let metrics = MatchScreenMetrics.standard

  var body: some View {
    let model = viewModel.screen
    VStack(spacing: CGFloat(metrics.spacing)) {
      if let banner = model.banner {
        ConnectionBanner(text: banner)
      }
      ScoreBarView(model: model)
      PlayerView(model: model)
      PollFeedLayout(feedMin: feedRow, gap: CGFloat(metrics.pollFeedGap)) {
        if let poll = model.poll {
          ScrollingPollPanel(poll: poll, focus: $focused) { viewModel.activate($0) }
        }
        FeedView(model: model, focus: $focused)
      }
      Announcer(text: model.announcement)
    }
    .padding(.horizontal, CGFloat(metrics.horizontalPadding))
    .padding(.vertical, CGFloat(metrics.verticalPadding))
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color(Palette.background).ignoresSafeArea())
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(ElementIds.appRoot)
    // VoiceOver's escape gesture is the mobile Back of FOCUS-001: it closes
    // the results if they show and never leaves the screen.
    .accessibilityAction(.escape) { _ = viewModel.back() }
    .onAppear {
      viewModel.start()
      focused = model.focus
    }
    .onChange(of: model.focusRequestKey) { _, _ in
      focused = viewModel.screen.focus
    }
    .onChange(of: focused) { _, now in
      // VoiceOver moved focus itself: tell the store (FocusPlan keeps it).
      if let now, now != viewModel.screen.focus { viewModel.focusMoved(now) }
    }
    .onChange(of: model.announcement) { _, text in
      Announcer.post(text)
    }
    .onChange(of: model.banner) { _, text in
      if let text { Announcer.post(text) }
    }
  }
}

/// The poll panel at its natural height when it fits, scrolling when the
/// layout gives it less (ViewThatFits picks the first child that fits).
struct ScrollingPollPanel: View {
  let poll: PollPanelModel
  let focus: AccessibilityFocusState<String?>.Binding
  let onActivate: @MainActor (String) -> Void

  var body: some View {
    ViewThatFits(in: .vertical) {
      PollPanelView(poll: poll, focus: focus, onActivate: onActivate)
      ScrollView(.vertical) {
        PollPanelView(poll: poll, focus: focus, onActivate: onActivate)
      }
    }
  }
}

/// Places the poll (when there is one) above the feed with PollFeedSplit: the
/// feed keeps at least [feedMin], the poll gets its natural height up to the
/// rest (android PollAndFeed, phase 3D).
struct PollFeedLayout: Layout {
  let feedMin: CGFloat
  let gap: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard let feed = subviews.last else { return }
    let poll = subviews.count > 1 ? subviews.first : nil
    let ideal = poll.map { Double($0.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil)).height) }
    let split = PollFeedSplit.compute(
      available: Double(bounds.height),
      pollIdeal: ideal,
      feedMin: Double(feedMin),
      gap: Double(gap)
    )
    poll?.place(
      at: CGPoint(x: bounds.minX, y: bounds.minY),
      anchor: .topLeading,
      proposal: ProposedViewSize(width: bounds.width, height: CGFloat(split.pollHeight))
    )
    feed.place(
      at: CGPoint(x: bounds.minX, y: bounds.minY + CGFloat(split.feedTop)),
      anchor: .topLeading,
      proposal: ProposedViewSize(width: bounds.width, height: CGFloat(split.feedHeight))
    )
  }
}
