import XCTest

@testable import MatchdayLive

/// The colours are android Theme.kt's (Palette), and every text/background pair
/// the screen uses meets WCAG AA for normal text (4.5:1).
final class PaletteTests: XCTestCase {
  func test_theColoursAreAndroidsPalette() {
    XCTAssertEqual(Palette.background.hex, 0x0B1320)
    XCTAssertEqual(Palette.surface.hex, 0x16213A)
    XCTAssertEqual(Palette.player.hex, 0x05080F)
    XCTAssertEqual(Palette.text.hex, 0xFFFFFF)
    XCTAssertEqual(Palette.textMuted.hex, 0xC9D3E3)
    XCTAssertEqual(Palette.accent.hex, 0xF2C14E)
    XCTAssertEqual(Palette.onAccent.hex, 0x1A1A1A)
    XCTAssertEqual(Palette.banner.hex, 0x8A1C1C)
    XCTAssertEqual(Palette.focusRing.hex, 0x4FD1FF)
    XCTAssertEqual(Palette.chosen.hex, 0x2E7D4F)
  }

  func test_R11_everyTextPairTheScreenUsesMeetsWcagAA() {
    XCTAssertFalse(Palette.textPairs.isEmpty)
    for pair in Palette.textPairs {
      let ratio = contrastRatio(pair.text, pair.background)
      XCTAssertGreaterThanOrEqual(ratio, 4.5, "\(pair.name): \(ratio)")
    }
  }

  func test_contrastRatioMatchesTheWcagFormula() {
    XCTAssertEqual(contrastRatio(RGB(hex: 0xFFFFFF), RGB(hex: 0x000000)), 21, accuracy: 0.001)
    XCTAssertEqual(contrastRatio(RGB(hex: 0x777777), RGB(hex: 0x777777)), 1, accuracy: 0.001)
    // ADR 0007 gives Android's pairs rounded down: white on navy 18:1, near-black on gold 10:1.
    XCTAssertEqual(contrastRatio(Palette.text, Palette.background), 18.6, accuracy: 0.1)
    XCTAssertEqual(contrastRatio(Palette.onAccent, Palette.accent), 10.4, accuracy: 0.3)
  }
}
