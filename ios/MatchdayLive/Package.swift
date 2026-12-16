// swift-tools-version:6.0
// NOT the app's build. The app is built by Xcode from ios/project.yml
// (XcodeGen) on the macOS runner. This manifest compiles the app's
// platform-neutral code (Sources/Model: configuration, view model, screen
// model, layout rules, test hooks) as the same module, MatchdayLive, and runs
// the app's unit tests (Tests/MatchdayLiveTests) on Linux with the same Swift
// 6.3.3 compiler as Xcode 26.6, so Swift 6 concurrency errors and logic bugs
// show up on Windows (Docker) before CI. Sources/App (SwiftUI, UIKit,
// QuartzCore) is not in it: only the macOS runner compiles that. ADR 0011.
import PackageDescription

let package = Package(
  name: "MatchdayLiveLinuxCheck",
  platforms: [.iOS(.v17), .macOS(.v14)],
  dependencies: [
    .package(path: "../Core")
  ],
  targets: [
    .target(
      name: "MatchdayLive",
      dependencies: [
        .product(name: "MatchdayCore", package: "Core"),
        .product(name: "MatchdayNet", package: "Core"),
      ],
      path: "Sources/Model"
    ),
    .testTarget(
      name: "MatchdayLiveTests",
      dependencies: [
        "MatchdayLive",
        .product(name: "MatchdayCore", package: "Core"),
        .product(name: "MatchdayNet", package: "Core"),
      ],
      path: "Tests/MatchdayLiveTests"
    ),
  ],
  swiftLanguageModes: [.v6]
)
