import Foundation
import OctoboardProtocol

// Which text of the terminal's output is a file path worth asking the daemon about, ported from the desktop window's
// `terminal/links/pathLinks.ts` ("File paths" in `docs/product/terminal-links.md`). Whether a path names anything is
// the daemon's to say (`probe_path_links`); this only finds the candidates and where they are on screen.

/// What the daemon answered for a path: what it names and, for a file of the project (or a folder's README or index
/// file), where to read it from.
public struct PathAnswer: Equatable, Sendable {
  public enum Kind: Equatable, Sendable {
    case file
    case directory
    case none
  }

  public var kind: Kind
  public var view: ControlOutput.PathLinkView?
  /// The host never opens the file; only the viewer shows it.
  public var viewerOnly: Bool

  public init(kind: Kind, view: ControlOutput.PathLinkView? = nil, viewerOnly: Bool = false) {
    self.kind = kind
    self.view = view
    self.viewerOnly = viewerOnly
  }

  public static let none = PathAnswer(kind: .none)

  /// The answer a client with no file manager of the host on its screen takes from the daemon's, as a remote window of
  /// the desktop application does: a folder is a link only when it has a README or index file for the viewer; a kind
  /// this build does not know is none.
  public init(remote link: ControlOutput.PathLink) {
    switch link.kind {
    case .file: self.init(kind: .file, view: link.view, viewerOnly: link.viewerOnly == true)
    case .directory where link.view != nil: self.init(kind: .directory, view: link.view)
    default: self.init(kind: .none)
    }
  }

  var isLink: Bool { kind != .none }
}

/// A path as the person tapped it, with the daemon's answer for it and its line, if the text gave one.
public struct PathLinkTarget: Equatable, Sendable {
  public var path: String
  public var line: Int?
  public var answer: PathAnswer

  public init(path: String, line: Int? = nil, answer: PathAnswer) {
    self.path = path
    self.line = line
    self.answer = answer
  }
}

/// A path found in a run of text: the scalars `start` to `end` (exclusive) read as a path with an optional
/// `:line[:col]` after it (or a compiler's `(line,col)`), and `path` without that suffix.
public struct PathCandidate: Equatable, Sendable {
  public var start: Int
  public var end: Int
  public var path: String
  public var line: Int?
}

/// A path found in the terminal's rows, where it is on screen.
public struct PathMatch: Equatable, Sendable {
  public var path: String
  public var line: Int?
  /// The cells it fills, one segment per row.
  public var segments: [LinkSegment]
  /// It runs over a break the program made in the line, so its pieces are candidates as well.
  public var joined: Bool
}

public enum PathLinks {
  /// The longest text taken as a path.
  static let maxPathChars = 1024
  /// The narrowest width taken as the one a program laid its lines out at.
  static let minLayoutWidth = 40

  // MARK: Characters

  /// JavaScript's `\s`, which the desktop's patterns use.
  static func isBlank(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: true
    default: false
    }
  }

  static func isCJKPunctuation(_ scalar: Unicode.Scalar) -> Bool {
    (0x3000...0x303F).contains(scalar.value) || (0xFF00...0xFFEF).contains(scalar.value)
  }

  /// The characters a path is made of in running text: not blanks, quotes, brackets, pipes or full-width punctuation. A
  /// backslash ends one too, except in a Windows host's paths, where it separates names.
  static func isPathScalar(_ scalar: Unicode.Scalar, windows: Bool) -> Bool {
    if isBlank(scalar) || isCJKPunctuation(scalar) { return false }
    switch scalar {
    case "\"", "'", "`", "<", ">", "(", ")", "[", "]", "{", "}", "|", "^", "*", "?": return false
    case "\\": return windows
    default: return true
    }
  }

  /// What may stand right before a path: a blank, or an opening quote or bracket, a comma, a semicolon or an equals
  /// sign.
  static func isPathStart(_ scalar: Unicode.Scalar) -> Bool {
    if isBlank(scalar) || isCJKPunctuation(scalar) { return true }
    switch scalar {
    case "\"", "'", "`", "(", "[", "<", "{", "=", ",", ";": return true
    default: return false
    }
  }

  static func isPathCell(_ cell: String, windows: Bool) -> Bool {
    // One character a path may hold, as the desktop's one-character pattern reads a cell.
    let scalars = cell.unicodeScalars
    guard scalars.count == 1, let scalar = scalars.first, scalar.value <= 0xFFFF else { return false }
    return isPathScalar(scalar, windows: windows)
  }

  static func isDigit(_ scalar: Unicode.Scalar) -> Bool { ("0"..."9").contains(scalar) }

  // MARK: Candidates

  /// Whether `path` has the shape of one: absolute, under the home directory, or relative with a directory in it, or a
  /// file name with an extension when a line follows it.
  static func isPathLike(_ path: [Unicode.Scalar], hasLine: Bool, windows: Bool) -> Bool {
    let text = String(String.UnicodeScalarView(path))
    if text.hasPrefix("/") { return path.count > 1 }
    if text.hasPrefix("~/") { return path.count > 2 }
    if windows {
      let length = HostPath.rootLength(text, windows: true)
      if length > 0 { return text.count > length }
      if text.hasPrefix("~\\") { return path.count > 2 }
    }
    let hasWord = path.contains { scalar in
      switch scalar.properties.generalCategory {
      case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber,
        .letterNumber, .otherNumber:
        true
      default: scalar == "_"
      }
    }
    guard hasWord else { return false }
    if path.contains("/") || (windows && path.contains("\\")) { return true }
    guard hasLine, path.count >= 3 else { return false }
    for index in 1..<(path.count - 1) where path[index] == "." && path[index - 1] != "." && path[index + 1] != "." {
      return true
    }
    return false
  }

  /// The paths a run of text appears to mention: absolute (`/…`), home-relative (`~/…`) and relative with a directory
  /// in them (`src/a.ts`, `./a`, `../a`), or with a `:line` after a file name (`a.ts:42`), each optionally mentioned
  /// with a leading `@`. A trailing `.`, `,`, `;`, `:`, `!` or `?` is not part of one, and an address is not one.
  public static func candidates(_ text: [Unicode.Scalar], windows: Bool = false) -> [PathCandidate] {
    var found: [PathCandidate] = []
    var index = 0
    while index < text.count {
      guard isPathScalar(text[index], windows: windows), index == 0 || isPathStart(text[index - 1]) else {
        index += 1
        continue
      }
      var end = index
      while end < text.count, isPathScalar(text[end], windows: windows) { end += 1 }
      defer { index = end }
      let token = Array(text[index..<end])
      let next: Unicode.Scalar? = end < text.count ? text[end] : nil
      // A path that goes on into a bracket is a route pattern (`app/[id]/page.tsx`); a parenthesis after a folder too.
      let endsInSeparator = token.last == "/" || (windows && token.last == "\\")
      if next == "[" || next == "{" || (next == "(" && endsInSeparator) { continue }
      // An `@` in front is a mention of the path, not part of it.
      let mention = token.first == "@" ? 1 : 0
      var body = Array(token.dropFirst(mention))
      while let last = body.last, ".,;:!?".unicodeScalars.contains(last) { body.removeLast() }
      let bodyText = String(String.UnicodeScalarView(body))
      if body.isEmpty || body.count > maxPathChars || bodyText.contains("://") || bodyText.hasPrefix("//") { continue }
      let (path, suffixLine) = splitLine(body)
      guard isPathLike(path, hasLine: suffixLine != nil, windows: windows) else { continue }
      let line = suffixLine ?? (next == "(" ? compilerLine(Array(text[end...])) : nil)
      found.append(
        PathCandidate(
          start: index + mention, end: index + mention + body.count, path: String(String.UnicodeScalarView(path)),
          line: line.flatMap { $0 > 0 ? $0 : nil }))
    }
    return found
  }

  /// `:line` or `:line:column` at the end of `token`: the path before it and the line.
  static func splitLine(_ token: [Unicode.Scalar]) -> ([Unicode.Scalar], Int?) {
    func digits(endingAt end: Int) -> Int? {
      var start = end
      while start > 0, isDigit(token[start - 1]) { start -= 1 }
      return start < end && start > 0 && token[start - 1] == ":" ? start : nil
    }
    guard let last = digits(endingAt: token.count) else { return (token, nil) }
    var lineStart = last
    if let earlier = digits(endingAt: last - 1) { lineStart = earlier }
    let lineEnd = lineStart == last ? token.count : last - 1
    let line = Int(String(String.UnicodeScalarView(token[lineStart..<lineEnd])))
    return (Array(token[..<(lineStart - 1)]), line)
  }

  /// The line of a compiler's `(line,col)` right after a path.
  static func compilerLine(_ rest: [Unicode.Scalar]) -> Int? {
    guard rest.first == "(" else { return nil }
    var index = 1
    while index < rest.count, isDigit(rest[index]) { index += 1 }
    guard index > 1 else { return nil }
    let line = Int(String(String.UnicodeScalarView(rest[1..<index])))
    if index < rest.count, rest[index] == "," {
      var column = index + 1
      while column < rest.count, isDigit(rest[column]) { column += 1 }
      guard column > index + 1 else { return nil }
      index = column
    }
    return index < rest.count && rest[index] == ")" ? line : nil
  }

  // MARK: Rows

  /// Whether `row` may carry on a path that ends on the line `above`, and the column it does from.
  static func continuesPath(windows: Bool, above: [LineRow], row: TerminalRow, layout: LineLayout) -> Int? {
    let length = TerminalLines.lineLength(above)
    if length < layout.cols && !(length >= minLayoutWidth && length >= layout.longest) { return nil }
    let cells = TerminalLines.lineCells(above)
    let end = TerminalLines.textEnd(cells)
    guard end > 0, isPathCell(cells[end - 1], windows: windows) else { return nil }
    let from = TerminalLines.indent(of: row.cells)
    return from < row.cells.count && isPathCell(row.cells[from], windows: windows) ? from : nil
  }

  static func chain(windows: Bool) -> LineChain {
    LineChain(
      continues: { continuesPath(windows: windows, above: $0, row: $1, layout: $2) }, maxChars: maxPathChars)
  }

  /// The candidates in a joined line that run over a program break, each break also taken as a start of its own.
  static func joinedCandidates(_ text: [Unicode.Scalar], joins: [Int], windows: Bool) -> [PathCandidate] {
    guard !joins.isEmpty else { return [] }
    var seen = Set<[Int]>()
    var found: [PathCandidate] = []
    for offset in [0] + joins {
      for candidate in candidates(Array(text[offset...]), windows: windows) {
        let start = candidate.start + offset
        let end = candidate.end + offset
        guard TerminalLines.crossesJoin(joins, start, end), seen.insert([start, end]).inserted else { continue }
        var moved = candidate
        moved.start = start
        moved.end = end
        found.append(moved)
      }
    }
    return found
  }

  static func matches(in content: LineText, _ candidates: [PathCandidate]) -> [PathMatch] {
    candidates.map { candidate in
      PathMatch(
        path: candidate.path, line: candidate.line,
        segments: TerminalLines.matchCells(content.at, candidate.start, candidate.end),
        joined: TerminalLines.crossesJoin(content.joins, candidate.start, candidate.end))
    }
  }

  /// The paths in the logical lines touching rows `from` to `to` (1-based buffer lines, both inclusive). A path the
  /// program itself broke onto another row is found twice over: joined, and as the pieces on each row.
  public static func matches(
    _ rowAt: @escaping (Int) -> TerminalRow?, from: Int, to: Int, windows: Bool = false
  ) -> [PathMatch] {
    let read = TerminalLines.cached(rowAt)
    var found: [PathMatch] = []
    for line in TerminalLines.logicalLines(read, from: from, to: to) {
      let content = TerminalLines.lineText(line)
      found += matches(in: content, candidates(content.text, windows: windows))
    }
    for line in TerminalLines.logicalLines(read, from: from, to: to, chain: chain(windows: windows)) {
      let content = TerminalLines.lineText(line)
      found += matches(in: content, joinedCandidates(content.text, joins: content.joins, windows: windows))
    }
    return found
  }

  /// Whether every cell of `piece` is one of `whole`'s.
  static func covers(_ whole: [LinkSegment], _ piece: [LinkSegment]) -> Bool {
    piece.allSatisfy { cell in
      whole.contains { $0.y == cell.y && $0.col <= cell.col && cell.col + cell.width <= $0.col + $0.width }
    }
  }

  /// The matches `found` says are paths. A joined match wins over the pieces it is made of, which count only where no
  /// joined match was found over them.
  public static func found(_ matches: [PathMatch], _ isLink: (String) -> Bool) -> [PathMatch] {
    let hits = matches.filter { isLink($0.path) }
    let joined = hits.filter(\.joined)
    return hits.filter { match in match.joined || !joined.contains { covers($0.segments, match.segments) } }
  }
}
