import Foundation

/// The switches of the viewer's find bar (`packages/ui/src/viewer/find/find.ts`).
public struct ViewerFindOptions: Equatable, Hashable, Sendable {
  public var matchCase = false
  public var wholeWord = false
  public var regex = false

  public init(matchCase: Bool = false, wholeWord: Bool = false, regex: Bool = false) {
    self.matchCase = matchCase
    self.wholeWord = wholeWord
    self.regex = regex
  }
}

/// What a search of a text found.
public struct ViewerFindResult: Equatable, Sendable {
  /// The matches in order, as ranges into the searched text.
  public var matches: [Range<String.Index>]
  /// There were more than `ViewerFind.maxMatches`; the rest are not listed.
  public var capped: Bool
  /// The query is a regular expression that does not compile.
  public var invalid: Bool

  public init(matches: [Range<String.Index>] = [], capped: Bool = false, invalid: Bool = false) {
    self.matches = matches
    self.capped = capped
    self.invalid = invalid
  }

  public static let empty = ViewerFindResult()
}

/// Find in the file: the same matching as the desktop viewer's find bar. A plain query is matched literally; with
/// regular expressions it is an ICU one, in which `^` and `$` match at each line's start and end; without Match case
/// upper and lower case are not told apart; Whole word takes only a match that no letter, digit or underscore stands
/// right before or after; a match of no characters is not counted.
public enum ViewerFind {
  /// The most matches found, since each is highlighted: past it the count reads "n of m+".
  public static let maxMatches = 5000

  public static func search(_ text: String, query: String, options: ViewerFindOptions) -> ViewerFindResult {
    guard !query.isEmpty else { return .empty }
    let source = options.regex ? query : NSRegularExpression.escapedPattern(for: query)
    let word = "[\\p{L}\\p{N}_]"
    let pattern = options.wholeWord ? "(?<!\(word))(?:\(source))(?!\(word))" : source
    var flags: NSRegularExpression.Options = [.anchorsMatchLines]
    if !options.matchCase { flags.insert(.caseInsensitive) }
    guard let expression = try? NSRegularExpression(pattern: pattern, options: flags) else {
      return ViewerFindResult(invalid: true)
    }
    var result = ViewerFindResult()
    expression.enumerateMatches(in: text, range: NSRange(text.startIndex..., in: text)) { match, _, stop in
      guard let match, match.range.length > 0, let range = Range(match.range, in: text) else { return }
      if result.matches.count == maxMatches {
        result.capped = true
        stop.pointee = true
        return
      }
      result.matches.append(range)
    }
    return result
  }

  /// The index of the match one step from `current` among `count`, going round at both ends.
  public static func step(_ current: Int, count: Int, forward: Bool) -> Int {
    guard count > 0 else { return 0 }
    return (current + (forward ? 1 : -1) + count) % count
  }
}

/// Lines of a text, as `CodeView` counts them.
public enum ViewerLines {
  /// The range of line number `line` (from 1) without its line ending, nil for a line the text does not have: a text
  /// ending in a newline has no empty last line.
  public static func range(ofLine line: Int, in text: String) -> Range<String.Index>? {
    guard line >= 1 else { return nil }
    let utf8 = text.utf8
    let newline = UInt8(ascii: "\n")
    var start = utf8.startIndex
    for _ in 1..<line {
      guard let end = utf8[start...].firstIndex(of: newline) else { return nil }
      start = utf8.index(after: end)
    }
    guard start < utf8.endIndex else { return nil }
    var end = utf8[start...].firstIndex(of: newline) ?? utf8.endIndex
    if end > start, utf8[utf8.index(before: end)] == UInt8(ascii: "\r") { end = utf8.index(before: end) }
    return start..<end
  }
}
