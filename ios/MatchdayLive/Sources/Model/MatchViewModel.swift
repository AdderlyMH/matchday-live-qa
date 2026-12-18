import MatchdayCore
import Observation

/// The screen's view model (android/app MatchViewModel): it owns the core's
/// MatchStore and publishes its UiState to SwiftUI.
///
/// Main-actor bridge (ADR 0011): the store runs on the core thread, which in
/// the app is the main queue (MatchdayNet posts every network callback there,
/// and the scheduler runs there), and the main queue is the main actor's
/// executor. So every state the store publishes already arrives on the main
/// actor; `MainActor.assumeIsolated` states that, and stops the app (in debug
/// and release alike) if a state ever arrived from another thread, instead of
/// letting SwiftUI read it in a race.
@MainActor
@Observable
final class MatchViewModel {
  /// The last state the store published.
  private(set) var ui: UiState

  private let store: MatchStore
  private var started = false

  init(store: MatchStore) {
    self.store = store
    ui = store.state
    store.observe { [weak self] state in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.ui = state
        self.screenPublished()
      }
    }
    published = screen
  }

  /// Where a focus request goes when it cannot wait for the view: the view
  /// binds VoiceOver focus to the id it is given. Called only when an update
  /// removes the element focus was on (OK on poll-dismiss, Back on the
  /// results, the kill switch), in that same update, before anything can
  /// sample or draw the new screen, so focus is never on a removed element
  /// (the second iOS CI run, FOCUS-001: one frame with poll-panel gone and
  /// focus still on poll-dismiss). Every other request (a poll opening or
  /// closing, where the old target stays on screen and the new one is about
  /// to appear) the view binds once it has drawn the new screen, through its
  /// focusRequestKey, as before.
  @ObservationIgnored var focusRequestHandler: (@MainActor (String) -> Void)?
  /// The screen of the previous update.
  @ObservationIgnored private var published: ScreenModel?

  /// Every text and id the screen shows.
  var screen: ScreenModel { ScreenModel(ui) }

  /// The server time the screen is drawn with (debug hook testhook-clock, phase 7B).
  var serverNowMs: Int? { store.serverNowMs }

  func start() {
    if started { return }
    started = true
    store.start()
  }

  func stop() {
    started = false
    store.stop()
  }

  /// A tap (or activate) on an element, by its shared id.
  func activate(_ id: String) { store.activate(id) }

  /// The accessibility escape gesture: closes the results if they show; never leaves the screen.
  @discardableResult
  func back() -> Bool { store.back() }

  /// After each update: if it asked for a new focus target AND removed the
  /// element focus was on, hand the new target to the view now.
  private func screenPublished() {
    let current = screen
    defer { published = current }
    guard let focusRequestHandler, let previous = published,
      current.focusRequestKey != previous.focusRequestKey,
      !current.elementIds.contains(previous.focus)
    else { return }
    focusRequestHandler(current.focus)
  }

  /// VoiceOver moved focus to the element with this shared id.
  func focusMoved(_ id: String) { store.focusMoved(id) }
}
