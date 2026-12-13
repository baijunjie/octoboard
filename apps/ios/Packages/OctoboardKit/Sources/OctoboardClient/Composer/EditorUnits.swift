import Foundation

/// A unit of the composer editor's text, as the editor counts it: a UTF-16 code unit, or a chip (one `U+FFFC` of the
/// editor's text standing for its token).
public enum EditorUnit: Equatable, Sendable {
  case code(UInt16)
  case chip(ComposerToken)

  /// How much of `before` and `after` is the same at either end: the editor replaces only what lies between when the
  /// composer changes its text (a pick), so the rest keeps its chips, its attributes and the undo steps over it. Never
  /// between the two UTF-16 halves of one character, and the two runs never overlap.
  public static func common(_ before: [EditorUnit], _ after: [EditorUnit]) -> (prefix: Int, suffix: Int) {
    var prefix = 0
    while prefix < before.count, prefix < after.count, before[prefix] == after[prefix] { prefix += 1 }
    var suffix = 0
    while suffix < before.count - prefix, suffix < after.count - prefix,
      before[before.count - 1 - suffix] == after[after.count - 1 - suffix]
    {
      suffix += 1
    }
    if prefix > 0, case .code(let unit) = before[prefix - 1], UTF16.isLeadSurrogate(unit) { prefix -= 1 }
    if suffix > 0, case .code(let unit) = before[before.count - suffix], UTF16.isTrailSurrogate(unit) {
      suffix -= 1
    }
    return (prefix, suffix)
  }

  /// Where `selection` goes as the composer replaces `range` of the editor's text by `replacement` units: it keeps its
  /// place in the text around the change, moved past what went in where it was at or past the change, or in what was
  /// replaced. So a caret at the end of the text stays at its end as text is appended (a Quote, Add as context), for
  /// what the user types next to follow it, as on the desktop, and a caret elsewhere stays where it was.
  public static func selection(
    _ selection: NSRange, replacing range: NSRange, by replacement: Int
  ) -> NSRange {
    if selection.location >= NSMaxRange(range) {
      return NSRange(location: selection.location + replacement - range.length, length: selection.length)
    }
    if NSMaxRange(selection) > range.location {
      return NSRange(location: range.location + replacement, length: 0)
    }
    return selection
  }
}
