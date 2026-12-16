import Foundation

/// A colour as 0xRRGGBB, kept free of SwiftUI so the contrast rule is tested on Linux.
struct RGB: Equatable, Sendable {
  let hex: UInt32

  init(hex: UInt32) { self.hex = hex }

  var red: Double { Double((hex >> 16) & 0xFF) / 255 }
  var green: Double { Double((hex >> 8) & 0xFF) / 255 }
  var blue: Double { Double(hex & 0xFF) / 255 }

  /// WCAG 2 relative luminance.
  var luminance: Double {
    func channel(_ c: Double) -> Double { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
    return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
  }
}

/// WCAG 2 contrast ratio, 1 to 21.
func contrastRatio(_ a: RGB, _ b: RGB) -> Double {
  let (light, dark) = a.luminance >= b.luminance ? (a.luminance, b.luminance) : (b.luminance, a.luminance)
  return (light + 0.05) / (dark + 0.05)
}

/// One dark scheme, the same colours as android/app Theme.kt.
enum Palette {
  static let background = RGB(hex: 0x0B1320)
  static let surface = RGB(hex: 0x16213A)
  static let player = RGB(hex: 0x05080F)
  static let text = RGB(hex: 0xFFFFFF)
  static let textMuted = RGB(hex: 0xC9D3E3)
  static let accent = RGB(hex: 0xF2C14E)
  static let onAccent = RGB(hex: 0x1A1A1A)
  static let banner = RGB(hex: 0x8A1C1C)
  static let focusRing = RGB(hex: 0x4FD1FF)
  static let chosen = RGB(hex: 0x2E7D4F)

  struct TextPair: Sendable {
    let name: String
    let text: RGB
    let background: RGB
  }

  /// Every text/background pair the screen draws (PaletteTests holds them to WCAG AA).
  static let textPairs: [TextPair] = [
    TextPair(name: "text on background", text: text, background: background),
    TextPair(name: "text on surface", text: text, background: surface),
    TextPair(name: "muted text on surface", text: textMuted, background: surface),
    TextPair(name: "muted text on background", text: textMuted, background: background),
    TextPair(name: "player state on player", text: textMuted, background: player),
    TextPair(name: "text on player", text: text, background: player),
    TextPair(name: "ad overlay text", text: onAccent, background: accent),
    TextPair(name: "option button text", text: onAccent, background: accent),
    TextPair(name: "results label on surface", text: accent, background: surface),
    TextPair(name: "banner text", text: text, background: banner),
    TextPair(name: "chosen option text", text: text, background: chosen),
  ]
}
