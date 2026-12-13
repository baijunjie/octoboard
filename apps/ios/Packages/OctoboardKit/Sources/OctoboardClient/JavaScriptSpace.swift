import Foundation

/// JavaScript's whitespace (`\s`, `trim`), which the desktop's patterns read: its composer's Markdown's and its terminal
/// links'. ICU's `\s` and Swift's `isWhitespace` take in U+0085 and leave out U+FEFF, the other way round, so the ports
/// spell it out; the Markdown ones spell out `[0-9]` for `\d` too (ICU's takes in every script's digits), and `\z` for
/// `$` where the text may end in a line break, before which ICU's `$` also matches (`$` stays where it cannot, as in
/// an address).
enum JavaScriptSpace {
  /// The members, for a bracket expression.
  static let members = #"\t\n\u000B\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF"#

  static func contains(_ scalar: Unicode.Scalar) -> Bool {
    scalar.value <= 0xFFFF && contains(UInt16(scalar.value))
  }

  static func contains(_ unit: UInt16) -> Bool {
    switch unit {
    case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: true
    default: false
    }
  }
}

extension Character {
  /// Whether this is one of JavaScript's whitespace characters (`JavaScriptSpace`).
  var isJavaScriptSpace: Bool { utf16.count == 1 && JavaScriptSpace.contains(utf16.first!) }
}
