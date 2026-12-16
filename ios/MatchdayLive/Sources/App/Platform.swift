import MatchdayNet
import QuartzCore
import SwiftUI

extension Color {
  /// A Palette colour (sRGB).
  init(_ rgb: RGB) {
    self.init(.sRGB, red: rgb.red, green: rgb.green, blue: rgb.blue, opacity: 1)
  }
}

/// "Next frame" = the next display refresh (android: Choreographer), so every
/// live message that arrives before it is drawn in one SwiftUI update (R-01).
/// The core asks on the main queue, which is the main actor.
final class DisplayLinkFrames: FrameSource {
  private let driver: DisplayLinkDriver

  @MainActor
  init() { driver = DisplayLinkDriver() }

  func nextFrame(_ callback: @escaping () -> Void) {
    let box = CoreBound(callback)
    let driver = self.driver
    MainActor.assumeIsolated { driver.enqueue(box) }
  }
}

/// Runs the callbacks queued for the next frame from a CADisplayLink that
/// exists only while callbacks are waiting.
@MainActor
private final class DisplayLinkDriver: NSObject {
  private var link: CADisplayLink?
  private var waiting: [CoreBound<() -> Void>] = []

  func enqueue(_ callback: CoreBound<() -> Void>) {
    waiting.append(callback)
    if link == nil {
      let link = CADisplayLink(target: self, selector: #selector(tick))
      link.add(to: .main, forMode: .common)
      self.link = link
    }
  }

  @objc private func tick() {
    link?.invalidate()
    link = nil
    let due = waiting
    waiting.removeAll()
    for callback in due { callback.value() }
  }
}
