import SwiftUI

/// Matchday Live for iPhone (phase 4B, ADR 0011): one screen that follows
/// live-sim and vote-service, like android/app.
@main
struct MatchdayLiveApp: App {
  @State private var launch: Launch

  init() {
    let process = ProcessInfo.processInfo
    let launch = AppWiring.launch(
      arguments: process.arguments,
      environment: process.environment,
      frames: DisplayLinkFrames()
    )
    #if DEBUG
      if case .ready(_, let config) = launch, config.testHooks {
        TestHooksControl.listen()
      }
    #endif
    _launch = State(initialValue: launch)
  }

  var body: some Scene {
    WindowGroup {
      RootView(launch: launch)
    }
  }
}

/// The match screen, the launch error, or nothing while hosting unit tests.
struct RootView: View {
  let launch: Launch

  var body: some View {
    switch launch {
    case .ready(let viewModel, _):
      MatchScreen(viewModel: viewModel)
    case .invalid(let message):
      ConfigErrorView(message: message)
    case .unitTestHost:
      Color(Palette.background).ignoresSafeArea()
    }
  }
}

/// Shown instead of the match when a launch setting is invalid (AppConfig):
/// the app never silently connects somewhere else.
struct ConfigErrorView: View {
  let message: String

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Matchday Live cannot start")
        .font(.title2.bold())
        .accessibilityAddTraits(.isHeader)
      Text(message)
        .font(.body)
      Text("Fix the launch argument or environment variable and launch the app again.")
        .font(.body)
        .foregroundStyle(Color(Palette.textMuted))
    }
    .foregroundStyle(Color(Palette.text))
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(Color(Palette.background).ignoresSafeArea())
  }
}
