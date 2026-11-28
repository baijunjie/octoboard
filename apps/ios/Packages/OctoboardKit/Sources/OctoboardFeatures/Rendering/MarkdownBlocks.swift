import Foundation

/// A Markdown source cut into the pieces `MarkdownView` lays out one by one: prose, which Textual renders, and fenced
/// code, which the app's own highlighter draws. Cutting is by lines, with no Markdown parser, so it is cheap enough to
/// run on every append of a streamed text.
enum MarkdownBlock: Equatable {
  /// Prose, a few blocks at a time.
  case prose(String)
  /// A fenced code block at the start of a line: its info string, its text without the fences, and whether the closing
  /// fence has arrived (a streamed block is open until it does).
  case code(info: String, text: String, closed: Bool)

  /// Roughly how much prose goes into one piece: pieces are what the lazy stack makes and what a streamed text
  /// re-renders only at its end, and Textual lays out its whole piece at once.
  static let proseTarget = 1500

  static func split(_ markdown: String) -> [MarkdownBlock] {
    let source = markdown.contains("\r\n") ? markdown.replacingOccurrences(of: "\r\n", with: "\n") : markdown
    let lines = source.split(separator: "\n", omittingEmptySubsequences: false)
    // A reference-style link or a footnote can be defined far from where it is used, so such a document is not cut.
    let cuttable = !lines.contains { isDefinition($0) }
    var blocks: [MarkdownBlock] = []
    var prose: [Substring] = []
    var proseSize = 0

    func flush() {
      let text = prose.joined(separator: "\n").trimmingCharacters(in: .newlines)
      if !text.isEmpty { blocks.append(.prose(taskBoxes(in: text))) }
      prose = []
      proseSize = 0
    }

    var index = 0
    while index < lines.count {
      let line = lines[index]
      if let fence = openingFence(line) {
        flush()
        var body: [Substring] = []
        var closed = false
        index += 1
        while index < lines.count {
          if isClosingFence(lines[index], matching: fence) {
            closed = true
            index += 1
            break
          }
          body.append(lines[index])
          index += 1
        }
        blocks.append(.code(info: fence.info, text: body.joined(separator: "\n"), closed: closed))
        continue
      }
      if cuttable, proseSize >= proseTarget, index > 0, lines[index - 1].allSatisfy({ $0 == " " }),
        startsBlock(line)
      {
        flush()
      }
      prose.append(line)
      proseSize += line.utf8.count + 1
      index += 1
    }
    flush()
    return blocks
  }

  /// Whether a prose piece draws any text outside its code: code in a quote or a list, or indented, stays in the prose.
  static func drawsTextOutsideCode(_ prose: String) -> Bool {
    // A piece that starts with a word in the first column starts with a paragraph: only the others need the parser.
    if prose.first?.isLetter == true { return true }
    guard let parsed = try? AttributedString(markdown: prose, options: .init(interpretedSyntax: .full)) else {
      return true
    }
    return parsed.runs.contains { run in
      let isCodeOrRule = run.presentationIntent?.components.contains { component in
        switch component.kind {
        // Textual draws a `math` fence as a formula, in the text rather than as code.
        case .codeBlock(let hint): hint?.lowercased() != "math"
        case .thematicBreak: true
        default: false
        }
      }
      return isCodeOrRule != true && parsed.characters[run.range].contains { !$0.isWhitespace }
    }
  }

  private struct Fence {
    var character: Character
    var length: Int
    var info: String
  }

  private static func openingFence(_ line: Substring) -> Fence? {
    guard let first = line.first, first == "`" || first == "~" else { return nil }
    let length = line.prefix { $0 == first }.count
    guard length >= 3 else { return nil }
    let info = line.dropFirst(length).trimmingCharacters(in: .whitespaces)
    if first == "`", info.contains("`") { return nil }
    return Fence(character: first, length: length, info: info)
  }

  private static func isClosingFence(_ line: Substring, matching fence: Fence) -> Bool {
    let run = line.prefix { $0 == fence.character }.count
    return run >= fence.length && line.dropFirst(run).allSatisfy { $0 == " " || $0 == "\t" }
  }

  /// Whether `line` is a link reference definition (`[x]: url`) or a footnote definition (`[^x]: text`).
  private static func isDefinition(_ line: Substring) -> Bool {
    let trimmed = line.drop { $0 == " " }
    guard line.count - trimmed.count <= 3, trimmed.first == "[", let close = trimmed.firstIndex(of: "]") else {
      return false
    }
    return trimmed[trimmed.index(after: close)...].hasPrefix(":")
  }

  /// Whether a piece may start at `line`: it starts in the first column with something that cannot continue a list
  /// item above it.
  private static func startsBlock(_ line: Substring) -> Bool {
    guard let first = line.first, first != " ", first != "\t" else { return false }
    if "-*+".contains(first), line.dropFirst().first == " " { return false }
    if first.isNumber {
      let rest = line.drop { $0.isNumber }
      if rest.first == "." || rest.first == ")" { return false }
    }
    return true
  }

  /// `text` with each GFM task box of a list item (`- [ ]`, `- [x]`) as a ballot-box glyph, since Textual draws the
  /// marker as plain text.
  private static func taskBoxes(in text: String) -> String {
    guard text.contains("[") else { return text }
    return text.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
      let indent = line.prefix { $0 == " " || $0 == "\t" }
      var rest = line.dropFirst(indent.count)
      guard let bullet = rest.first, "-*+".contains(bullet) else { return String(line) }
      rest = rest.dropFirst()
      guard rest.hasPrefix(" ["), rest.count >= 5 else { return String(line) }
      let box = rest.dropFirst(2)
      let state = box.first
      guard box.dropFirst().first == "]", box.dropFirst(2).first == " " || box.count == 2,
        state == " " || state == "x" || state == "X"
      else { return String(line) }
      return "\(indent)\(bullet) \(state == " " ? "\u{2610}" : "\u{2611}")\(box.dropFirst(2))"
    }.joined(separator: "\n")
  }
}
