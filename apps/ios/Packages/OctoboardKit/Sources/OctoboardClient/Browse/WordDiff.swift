import Foundation

/// The changed words of a diff's changed lines, which the diff marks with a deeper fill of the line's hue, as the
/// desktop window's diff does (`lineDiffType: "word"` of `@pierre/diffs`, which compares with jsdiff's
/// `diffWordsWithSpace`; "Opening a change" in `docs/product/project-pane-git-change-viewer.md`).
///
/// Each run of removed lines is paired with the run of added lines right after it, line by line in order, and every
/// pair is compared word by word, a line rewritten whole included: a word is a run of letters and digits of the Latin
/// scripts and `_` (jsdiff's word characters), a run of blanks, or any other single character. The words not common to
/// both sides are the changed ones. A pair where either line is longer than `maxLineLength` is not marked, nor is a
/// line with no partner.
public enum WordDiff {
  /// The longest line compared, in UTF-16 code units as the desktop counts them (`maxLineDiffLength`).
  static let maxLineLength = 1000

  /// The changed parts of each changed line of `lines`, by its index, as ranges of character offsets into its text,
  /// adjacent changed words joined into one range.
  public static func changes(in lines: [UnifiedPatch.Line]) -> [Int: [Range<Int>]] {
    var result: [Int: [Range<Int>]] = [:]
    var index = 0
    while index < lines.count {
      guard lines[index].kind == .removed else {
        index += 1
        continue
      }
      let removedStart = index
      while index < lines.count, lines[index].kind == .removed { index += 1 }
      let addedStart = index
      while index < lines.count, lines[index].kind == .added { index += 1 }
      let pairs = min(addedStart - removedStart, index - addedStart)
      for offset in 0..<pairs {
        let old = removedStart + offset
        let new = addedStart + offset
        guard let (oldRanges, newRanges) = compare(lines[old].text, lines[new].text) else { continue }
        if !oldRanges.isEmpty { result[old] = oldRanges }
        if !newRanges.isEmpty { result[new] = newRanges }
      }
    }
    return result
  }

  /// The changed ranges of `old` and of `new`; nil where either is past `maxLineLength`.
  static func compare(_ old: String, _ new: String) -> (old: [Range<Int>], new: [Range<Int>])? {
    guard old.utf16.count <= maxLineLength, new.utf16.count <= maxLineLength else { return nil }
    let oldWords = words(old)
    let newWords = words(new)
    let common = longestCommon(oldWords.map(\.text), newWords.map(\.text))
    return (ranges(oldWords, keeping: Set(common.map(\.old))), ranges(newWords, keeping: Set(common.map(\.new))))
  }

  struct Word {
    var text: Substring
    /// The word's place in its line, in characters.
    var range: Range<Int>
  }

  /// `line` cut into jsdiff's tokens: runs of word characters, runs of blanks, and every other character alone.
  static func words(_ line: String) -> [Word] {
    var words: [Word] = []
    var start = line.startIndex
    var offset = 0
    while start < line.endIndex {
      let kind = Kind(line[start])
      var end = line.index(after: start)
      if kind != .other {
        while end < line.endIndex, Kind(line[end]) == kind { end = line.index(after: end) }
      }
      let count = line.distance(from: start, to: end)
      words.append(Word(text: line[start..<end], range: offset..<offset + count))
      offset += count
      start = end
    }
    return words
  }

  private enum Kind {
    case word, blank, other

    init(_ character: Character) {
      guard let scalar = character.unicodeScalars.first else {
        self = .other
        return
      }
      if Self.isWordCharacter(scalar.value) {
        self = .word
      } else if character.isWhitespace && !character.isNewline {
        self = .blank
      } else {
        self = .other
      }
    }

    /// jsdiff's `extendedWordChars`: ASCII letters, digits and `_`, the soft hyphen, and the Latin letters of Latin-1,
    /// Latin Extended, IPA and spacing modifiers, and Latin Extended Additional.
    static func isWordCharacter(_ value: UInt32) -> Bool {
      switch value {
      case 0x30...0x39, 0x41...0x5A, 0x61...0x7A, 0x5F, 0xAD, 0xC0...0xD6, 0xD8...0xF6, 0xF8...0x2C6, 0x2C8...0x2D7,
        0x2DE...0x2FF, 0x1E00...0x1EFF:
        true
      default:
        false
      }
    }
  }

  /// The pairs of indices of the words common to both lines, in order: their longest common subsequence.
  static func longestCommon(_ old: [Substring], _ new: [Substring]) -> [(old: Int, new: Int)] {
    var prefix = 0
    while prefix < old.count, prefix < new.count, old[prefix] == new[prefix] { prefix += 1 }
    var suffix = 0
    while suffix < old.count - prefix, suffix < new.count - prefix,
      old[old.count - 1 - suffix] == new[new.count - 1 - suffix]
    {
      suffix += 1
    }
    let oldMiddle = Array(old[prefix..<old.count - suffix])
    let newMiddle = Array(new[prefix..<new.count - suffix])
    var pairs = (0..<prefix).map { (old: $0, new: $0) }
    if !oldMiddle.isEmpty, !newMiddle.isEmpty {
      // lengths[i][j]: the longest common subsequence of oldMiddle[i...] and newMiddle[j...]. A line is at most 1,000
      // code units, so the table stays small.
      var lengths = Array(repeating: Array(repeating: 0, count: newMiddle.count + 1), count: oldMiddle.count + 1)
      for i in stride(from: oldMiddle.count - 1, through: 0, by: -1) {
        for j in stride(from: newMiddle.count - 1, through: 0, by: -1) {
          lengths[i][j] =
            oldMiddle[i] == newMiddle[j] ? lengths[i + 1][j + 1] + 1 : max(lengths[i + 1][j], lengths[i][j + 1])
        }
      }
      var i = 0
      var j = 0
      while i < oldMiddle.count, j < newMiddle.count {
        if oldMiddle[i] == newMiddle[j] {
          pairs.append((i + prefix, j + prefix))
          i += 1
          j += 1
        } else if lengths[i + 1][j] >= lengths[i][j + 1] {
          i += 1
        } else {
          j += 1
        }
      }
    }
    pairs += (0..<suffix).map { (old: old.count - suffix + $0, new: new.count - suffix + $0) }
    return pairs
  }

  /// The ranges of the words not kept, adjacent ones joined.
  private static func ranges(_ words: [Word], keeping kept: Set<Int>) -> [Range<Int>] {
    var ranges: [Range<Int>] = []
    for (index, word) in words.enumerated() where !kept.contains(index) {
      if let last = ranges.last, last.upperBound == word.range.lowerBound {
        ranges[ranges.count - 1] = last.lowerBound..<word.range.upperBound
      } else {
        ranges.append(word.range)
      }
    }
    return ranges
  }
}
