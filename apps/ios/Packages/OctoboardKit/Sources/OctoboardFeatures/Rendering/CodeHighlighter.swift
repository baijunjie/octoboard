import Foundation
@preconcurrency import Highlightr
import SwiftUI

/// Syntax highlighting through highlight.js (the Highlightr package), the one highlighter of code files, diffs and
/// Markdown fences. highlight.js runs in a JavaScriptCore context that one thread at a time may use, so calls queue
/// behind a lock; call from a background task, never from the main actor. It reads about 0.25 MB a second, so large
/// text is highlighted in pieces (`CodeView` pages of lines, `DiffView` hunks) as they come into view and not at all
/// past `sizeLimit`. A piece is highlighted alone: a construct that spans two pieces, a block comment for one, loses
/// its colour in the piece that does not hold its opening.
///
/// The colours are the desktop viewer's GitHub high-contrast palettes, which keep every token at 4.5:1 on the diff's
/// fills: Highlightr loads only its own bundled themes, so the code is highlighted with the one that gives each role a
/// colour of its own (`sourceTheme`), and each role colour is mapped to the palette's (`roles`, generated from the
/// desktop's sources).
public final class CodeHighlighter: @unchecked Sendable {
  public static let shared = CodeHighlighter()

  /// The size in UTF-8 bytes past which a file (or a patch) is shown without highlighting: a file this large takes
  /// seconds of JavaScript to colour in full, and scrolling it would queue pages faster than they are coloured.
  public static let sizeLimit = 1 << 20

  private let lock = NSLock()

  private init() {}

  /// `code` coloured for `language` (`nil` leaves the text plain) in the theme of the light or dark appearance. Only
  /// the colours are set, so the caller's font and Dynamic Type apply.
  public func highlight(_ code: String, language: CodeLanguage?, dark: Bool) -> AttributedString {
    var plain = AttributedString(code)
    guard let language else { return plain }
    lock.lock()
    let output = highlightr()?.highlight(code, as: language.name, fastRender: true)
    lock.unlock()
    guard let output, output.string == code else { return plain }
    let palette = dark ? Self.darkPalette : Self.lightPalette
    output.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: output.length)) { value, range, _ in
      guard let color = value as? PlatformColor, let range = Range(range, in: code),
        let target = Range(range, in: plain)
      else { return }
      plain[target].foregroundColor = Self.rgb(color).flatMap { palette[$0] } ?? Color(platform: color)
    }
    return plain
  }

  private var highlighter: Highlightr?

  private func highlightr() -> Highlightr? {
    if let highlighter { return highlighter }
    guard let created = Highlightr(), created.setTheme(to: Self.sourceTheme) else { return nil }
    highlighter = created
    return created
  }

  /// Each source role colour's colour in the light and in the dark palette.
  private static let lightPalette = Dictionary(uniqueKeysWithValues: roles.map { ($0.source, DiffTints.hex($0.light)) })
  private static let darkPalette = Dictionary(uniqueKeysWithValues: roles.map { ($0.source, DiffTints.hex($0.dark)) })

  /// `color` as `0xrrggbb` in sRGB; nil for one that cannot be read so.
  static func rgb(_ color: PlatformColor) -> UInt32? {
    #if canImport(UIKit)
      let srgb: PlatformColor? = color
    #else
      let srgb = color.usingColorSpace(.sRGB)
    #endif
    var red: CGFloat = 0
    var green: CGFloat = 0
    var blue: CGFloat = 0
    var alpha: CGFloat = 0
    #if canImport(UIKit)
      guard let srgb, srgb.getRed(&red, green: &green, blue: &blue, alpha: &alpha) else { return nil }
    #else
      guard let srgb else { return nil }
      srgb.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
    #endif
    let byte = { (value: CGFloat) in UInt32(max(0, min(255, (value * 255).rounded()))) }
    return byte(red) << 16 | byte(green) << 8 | byte(blue)
  }

  /// `attributed` cut at its newlines, the newlines dropped; a text ending in a newline has no empty last line.
  public static func lines(of attributed: AttributedString) -> [AttributedString] {
    var lines: [AttributedString] = []
    var start = attributed.startIndex
    var index = start
    while index < attributed.endIndex {
      let next = attributed.characters.index(after: index)
      if attributed.characters[index] == "\n" {
        lines.append(AttributedString(attributed[start..<index]))
        start = next
      }
      index = next
    }
    if start < attributed.endIndex { lines.append(AttributedString(attributed[start...])) }
    return lines
  }
}

#if canImport(UIKit)
  import UIKit
  typealias PlatformColor = UIColor
  extension Color { init(platform color: UIColor) { self.init(uiColor: color) } }
#else
  import AppKit
  typealias PlatformColor = NSColor
  extension Color { init(platform color: NSColor) { self.init(nsColor: color) } }
#endif
