// swift-tools-version:6.0
// The iOS client's logic as a pure Swift package (phase 4A, ADR 0010): a port
// of android/core. Foundation only, so it builds and tests on Linux (Docker
// swift:6.3.3 locally, the same image as a CI job container) and on macOS.
import PackageDescription

let package = Package(
  name: "MatchdayCore",
  // iOS 17 / macOS 14: what the 4B SwiftUI app will target (Observation's
  // @Observable needs iOS 17); every simulator on the macOS runner (iOS 26.x) runs it.
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [
    .library(name: "MatchdayCore", targets: ["MatchdayCore"])
  ],
  targets: [
    .target(name: "MatchdayCore"),
    .testTarget(name: "MatchdayCoreTests", dependencies: ["MatchdayCore"]),
  ],
  swiftLanguageModes: [.v6]
)
