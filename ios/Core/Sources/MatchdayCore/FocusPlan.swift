/// Where focus goes after each state change, as pure functions (risk R-11; a
/// port of android/core FocusPlan.kt and tv-web's reconcileFocus). The screen
/// is a list of focus groups; each group is a list of focusable shared element
/// ids. On iOS the 4B screen moves accessibility focus to the result.
///
/// - When the poll panel appears (a group shows items none of which it showed
///   before), focus moves to its first item: the first option of a new poll,
///   poll-dismiss after the poll closes.
/// - When the focused element disappears (dismiss, ad break, kill switch),
///   focus moves to the nearest item left in its group, then to feed-list.
/// - The result is never empty: focus is never lost.
public enum FocusPlan {
  /// Where focus goes when nothing better is left. Always on screen.
  public static let fallback = ElementIds.feedList

  public struct Group: Sendable, Equatable {
    public var id: String
    public var items: [String]
    /// When this group shows new items (none of them shown before), focus moves to its first item.
    public var claimsFocus = false
  }

  public struct Layout: Sendable, Equatable {
    public var groups: [Group]

    public static let empty = Layout(groups: [])
  }

  /// The focus layout of a screen: the poll panel, then the feed.
  public static func layoutOf(_ ui: UiState) -> Layout {
    let pollItems: [String] =
      switch ui.poll {
      case nil: []
      case let poll? where poll.phase == .open: poll.options.map { ElementIds.pollOption($0.id) }
      case _?: [ElementIds.pollDismiss]
      }
    return Layout(groups: [
      Group(id: "poll", items: pollItems, claimsFocus: true),
      Group(id: "feed", items: [fallback]),
    ])
  }

  /// The focus target after the layout changes from [prev] to [next], with [focus] focused before.
  public static func next(prev: Layout, next: Layout, focus: String) -> String {
    for group in next.groups where group.claimsFocus && !group.items.isEmpty {
      let before = prev.groups.first { $0.id == group.id }?.items ?? []
      if !group.items.contains(where: before.contains) { return group.items[0] }
    }

    if locate(next, focus) != nil { return focus }

    if let was = locate(prev, focus) {
      let groupId = prev.groups[was.group].id
      if let same = next.groups.first(where: { $0.id == groupId }), !same.items.isEmpty {
        return same.items[min(was.item, same.items.count - 1)]
      }
    }
    return fallbackOf(next)
  }

  private static func locate(_ layout: Layout, _ id: String) -> (group: Int, item: Int)? {
    for (g, group) in layout.groups.enumerated() {
      if let index = group.items.firstIndex(of: id) { return (g, index) }
    }
    return nil
  }

  /// feed-list if it is on screen, else the first focusable, else feed-list anyway.
  private static func fallbackOf(_ layout: Layout) -> String {
    if locate(layout, fallback) != nil { return fallback }
    return layout.groups.first { !$0.items.isEmpty }?.items.first ?? fallback
  }
}
