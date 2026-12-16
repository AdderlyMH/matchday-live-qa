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
      MainActor.assumeIsolated { self?.ui = state }
    }
  }

  /// Every text and id the screen shows.
  var screen: ScreenModel { ScreenModel(ui) }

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

  /// VoiceOver moved focus to the element with this shared id.
  func focusMoved(_ id: String) { store.focusMoved(id) }
}
