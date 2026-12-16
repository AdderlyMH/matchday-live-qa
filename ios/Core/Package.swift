// swift-tools-version:6.0
// The iOS client's logic and network layer as a Swift package (ADR 0010, ADR
// 0011). Foundation and Dispatch only, so it builds and tests on Linux (Docker
// swift:6.3.3 locally, the same image as a CI job container) and on macOS.
//
//   MatchdayCore  the logic: a port of android/core (phase 4A)
//   MatchdayNet   URLSession adapters for the core's transports, the queue
//                 scheduler, the core thread (phase 4B)
//
// MatchdayNetIntegrationTests needs the Compose stack (`npm run ios:test:net`);
// `npm run ios:test` and CI skip it.
import PackageDescription

let package = Package(
  name: "MatchdayCore",
  // iOS 17 / macOS 14: what the SwiftUI app targets (Observation's @Observable
  // needs iOS 17); every simulator on the macOS runner (iOS 26.x) runs it.
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [
    .library(name: "MatchdayCore", targets: ["MatchdayCore"]),
    .library(name: "MatchdayNet", targets: ["MatchdayNet"]),
  ],
  targets: [
    .target(name: "MatchdayCore"),
    .target(name: "MatchdayNet", dependencies: ["MatchdayCore"]),
    .testTarget(name: "MatchdayCoreTests", dependencies: ["MatchdayCore"]),
    .testTarget(name: "MatchdayNetTests", dependencies: ["MatchdayCore", "MatchdayNet"]),
    .testTarget(name: "MatchdayNetIntegrationTests", dependencies: ["MatchdayCore", "MatchdayNet"]),
  ],
  swiftLanguageModes: [.v6]
)
