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
  #if DEBUG
    /// The phase 4C test hooks (ADR 0012), only with -MATCHDAY_TEST_HOOKS.
    var hooks: TestHookSampler? = nil
  #endif

  /// VoiceOver focus, by shared element id (FocusPlan's target).
  @AccessibilityFocusState private var focused: String?
  /// One full feed row; grows with Dynamic Type (the small-screen rule, R-11).
  @ScaledMetric(relativeTo: .body) private var feedRow: CGFloat = CGFloat(MatchScreenMetrics.standard.feedRow)

  /// The member's text size; MatchScreenLayout decides what changes with it (R-11).
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private let metrics = MatchScreenMetrics.standard

  private var layout: MatchScreenLayout { .forTextSize(TextSize(dynamicTypeSize)) }

  var body: some View {
    let model = viewModel.screen
    content(model)
      .padding(.horizontal, CGFloat(metrics.horizontalPadding))
      .padding(.vertical, CGFloat(metrics.verticalPadding))
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color(Palette.background).ignoresSafeArea())
      #if DEBUG
        // Inside app-root, on top of the layout: the hooks never move a real element.
        .overlay(alignment: .topLeading) {
          if let hooks { TestHookElements(sampler: hooks) }
        }
      #endif
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier(ElementIds.appRoot)
      // VoiceOver's escape gesture is the mobile Back of FOCUS-001: it closes
      // the results if they show and never leaves the screen.
      .accessibilityAction(.escape) { _ = viewModel.back() }
      .onAppear {
        // When an update removes the element focus is on (dismiss, the kill
        // switch), the view model hands over the new target in that same
        // update, so focus never stays on a removed element for a frame
        // (R-11, ADR 0011). Every other request is bound below, once drawn.
        viewModel.focusRequestHandler = { id in bindFocus(id) }
        viewModel.start()
        bindFocus(model.focus)
      }
      .onDisappear {
        viewModel.focusRequestHandler = nil
      }
      .onChange(of: model.focusRequestKey) { _, _ in
        bindFocus(viewModel.screen.focus)
      }
      .onChange(of: model.overlayVersion) { _, _ in
        // A flip of overlay.v2 swaps the overlay's views: VoiceOver focus is
        // bound again to the same shared id, now on the new view (R-07, ADR 0015).
        bindFocus(viewModel.screen.focus)
      }
      .onChange(of: focused) { _, now in
        // VoiceOver moved focus itself: tell the store (FocusPlan keeps it).
        if let now { userMovedFocus(to: now) }
      }
      .onChange(of: model.announcement) { _, text in
        Announcer.post(text)
      }
      .onChange(of: model.banner) { _, text in
        if let text { Announcer.post(text) }
      }
      #if DEBUG
        .onChange(of: hooks?.commandSerial ?? 0) { _, _ in
          runHookCommand()
        }
      #endif
  }

  /// The screen's blocks, in one ScrollView at every text size, so a size
  /// change re-lays out the same elements and never rebuilds them (the third
  /// iOS CI run: the audit, which changes the size itself, could no longer
  /// name a single element while the tree was swapped). Up to xxxLarge the
  /// blocks are exactly one viewport high, the ScrollView does not scroll,
  /// and the poll and the feed share what is left (phase 3D). At
  /// accessibility sizes the banner, score bar and player scroll away and the
  /// poll and the feed share one full viewport below them. The heights come
  /// from MatchScreenLayout.
  private func content(_ model: ScreenModel) -> some View {
    GeometryReader { viewport in
      ScrollView(.vertical) {
        blocks(model, viewport: Double(viewport.size.height))
      }
      .scrollDisabled(!layout.scrolls)
      .scrollBounceBehavior(.basedOnSize)
    }
  }

  private func blocks(_ model: ScreenModel, viewport: Double) -> some View {
    VStack(spacing: CGFloat(metrics.spacing)) {
      if let banner = model.banner {
        // overlay.v2 (phase 7B, OverlayV2Views.swift), read from the screen model on every update.
        if model.overlayVersion == 2 {
          ConnectionNotice(text: banner)
        } else {
          ConnectionBanner(text: banner)
        }
      }
      ScoreBarView(model: model, layout: layout)
      PlayerView(model: model, layout: layout)
      PollFeedLayout(feedMin: feedRow, gap: CGFloat(metrics.pollFeedGap)) {
        if let poll = model.poll {
          if model.overlayVersion == 2 {
            ScrollingPollCard(poll: poll, layout: layout, focus: $focused) { viewModel.activate($0) }
          } else {
            ScrollingPollPanel(poll: poll, layout: layout, focus: $focused) { viewModel.activate($0) }
          }
        }
        FeedView(model: model, focus: $focused)
      }
      .frame(height: layout.pollAndFeedHeight(viewport: viewport).map { CGFloat($0) })
      Announcer(text: model.announcement)
    }
    .frame(height: layout.blocksHeight(viewport: viewport).map { CGFloat($0) }, alignment: .top)
  }

  /// Binds VoiceOver focus to [id] (the store's FocusPlan target).
  private func bindFocus(_ id: String) {
    focused = id
    #if DEBUG
      hooks?.focusOn(id)
    #endif
  }

  /// VoiceOver focus is on [id] because the member moved it there.
  private func userMovedFocus(to id: String) {
    #if DEBUG
      hooks?.focusOn(id)
    #endif
    if id != viewModel.screen.focus { viewModel.focusMoved(id) }
  }

  #if DEBUG
    /// A command from the UI test (TestHooksControl): a VoiceOver swipe or
    /// the escape gesture, through the same code VoiceOver's own would run.
    private func runHookCommand() {
      guard let hooks, let command = hooks.lastCommand else { return }
      switch command {
      case .focusNext, .focusPrevious:
        let order = FrameSample(screen: viewModel.screen, focused: nil).focusable
        let current = hooks.focus.isEmpty ? nil : hooks.focus
        guard let next = HookFocus.step(from: current, in: order, forward: command == .focusNext) else { return }
        focused = next
        userMovedFocus(to: next)
      case .escape:
        _ = viewModel.back()
      }
    }
  #endif
}

/// The poll panel, built once, inside one ScrollView that scrolls only when
/// PollFeedLayout gives it less than its natural height (the feed keeps its
/// row). One panel structure: the first iOS CI run's audit reported every
/// poll text as "Dynamic Type partially unsupported" when a second copy of
/// the panel replaced the first at large sizes (ADR 0011).
struct ScrollingPollPanel: View {
  let poll: PollPanelModel
  var layout: MatchScreenLayout = .standard
  let focus: AccessibilityFocusState<String?>.Binding
  let onActivate: @MainActor (String) -> Void

  var body: some View {
    ScrollView(.vertical) {
      PollPanelView(poll: poll, layout: layout, focus: focus, onActivate: onActivate)
    }
    .scrollBounceBehavior(.basedOnSize)
  }
}

extension TextSize {
  /// SwiftUI's size, by its position in DynamicTypeSize.allCases (xSmall up
  /// to accessibility5, the same order as TextSize).
  init(_ size: DynamicTypeSize) {
    let position = Array(DynamicTypeSize.allCases).firstIndex(of: size) ?? TextSize.large.rawValue
    self = TextSize(rawValue: position) ?? (size.isAccessibilitySize ? .accessibility5 : .large)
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
