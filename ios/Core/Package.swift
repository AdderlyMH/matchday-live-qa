// swift-tools-version:6.0
// The iOS client's logic and network layer as a Swift package (ADR 0010, ADR
// 0011), and the UI tests' kit (ADR 0012). Foundation and Dispatch only, so it
// builds and tests on Linux (Docker swift:6.3.3 locally, the same image as a
// CI job container) and on macOS.
//
//   MatchdayCore          the logic: a port of android/core (phase 4A)
//   MatchdayNet           URLSession adapters for the core's transports, the
//                         queue scheduler, the core thread (phase 4B)
//   MatchdayTestKit       for the XCUITest suite: the live-sim, vote-service
//                         and net-switch control clients, the step log, and
//                         the source rules (scenario names, no fixed sleeps)
//                         (phase 4C, a port of android/testkit)
//   matchday-source-rules the command line of those source rules
//                         (`npm run ios:ui:check`, CI job ios-core)
//
// The *IntegrationTests targets need the Compose stack (`npm run ios:test:net`);
// `npm run ios:test` and CI skip them.
import PackageDescription

let package = Package(
  name: "MatchdayCore",
  // iOS 17 / macOS 14: what the SwiftUI app targets (Observation's @Observable
  // needs iOS 17); every simulator on the macOS runner (iOS 26.x) runs it.
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [
    .library(name: "MatchdayCore", targets: ["MatchdayCore"]),
    .library(name: "MatchdayNet", targets: ["MatchdayNet"]),
    .library(name: "MatchdayTestKit", targets: ["MatchdayTestKit"]),
    .executable(name: "matchday-source-rules", targets: ["matchday-source-rules"]),
  ],
  targets: [
    .target(name: "MatchdayCore"),
    .target(name: "MatchdayNet", dependencies: ["MatchdayCore"]),
    .target(name: "MatchdayTestKit"),
    .executableTarget(name: "matchday-source-rules", dependencies: ["MatchdayTestKit"]),
    // MatchdayTestKit: the pact writer of the consumer pacts (ADR 0013, phase 5B).
    .testTarget(name: "MatchdayCoreTests", dependencies: ["MatchdayCore", "MatchdayTestKit"]),
    .testTarget(name: "MatchdayNetTests", dependencies: ["MatchdayCore", "MatchdayNet"]),
    .testTarget(name: "MatchdayTestKitTests", dependencies: ["MatchdayTestKit"]),
    .testTarget(name: "MatchdayNetIntegrationTests", dependencies: ["MatchdayCore", "MatchdayNet"]),
    .testTarget(name: "MatchdayTestKitIntegrationTests", dependencies: ["MatchdayTestKit"]),
  ],
  swiftLanguageModes: [.v6]
)
