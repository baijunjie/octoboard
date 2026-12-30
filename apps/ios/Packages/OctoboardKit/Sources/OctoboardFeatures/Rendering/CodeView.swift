import SwiftUI

/// The lines of a text as ranges into it, found without copying the text: a line ends at `\n`, and a `\r` before it is
/// not part of the line. A text ending in a newline has no empty last line, and an empty text has no line.
struct CodeLines: Sendable {
  let text: String
  let ranges: [Range<String.Index>]

  init(_ text: String) {
    self.text = text
    var ranges: [Range<String.Index>] = []
    let utf8 = text.utf8
    var start = utf8.startIndex
    var index = start
    var previous: UInt8 = 0
    for byte in utf8 {
      if byte == UInt8(ascii: "\n") {
        let end = previous == UInt8(ascii: "\r") ? utf8.index(before: index) : index
        ranges.append(start..<end)
        start = utf8.index(after: index)
      }
      previous = byte
      utf8.formIndex(after: &index)
    }
    if start < utf8.endIndex { ranges.append(start..<utf8.endIndex) }
    self.ranges = ranges
  }

  var count: Int { ranges.count }

  func line(_ index: Int) -> Substring { text[ranges[index]] }

  /// The index of the line holding `position`, or the line before it when `position` is at a line's end.
  func lineIndex(containing position: String.Index) -> Int {
    var low = 0
    var high = ranges.count
    while low < high {
      let mid = (low + high) / 2
      if ranges[mid].upperBound < position { low = mid + 1 } else { high = mid }
    }
    return min(low, max(ranges.count - 1, 0))
  }
}

/// A read-only view of a text file: monospaced, with line numbers, wrapping or scrolling sideways, selectable, in the
/// colours of the code highlighter (`CodeHighlighter`).
///
/// Large files stay cheap because lines are never all alive at once: the text is cut into ranges once (off the main
/// actor), the lines are drawn in pages of `pageSize` inside a lazy stack, and a page is highlighted (in the
/// background) only when it comes into view. A file past `CodeHighlighter.sizeLimit` (1 MiB) is not highlighted.
///
/// Finding in the file is the caller's: it gives the matches as `highlights` (ranges into `text`, in order) and the one
/// to show as `currentHighlight` (an index into `highlights`), and the view scrolls that match's line to the middle.
public struct CodeView: View {
  /// How many lines make one page: the unit of lazy drawing and of highlighting.
  static let pageSize = 128

  public var text: String
  public var language: CodeLanguage?
  public var wrap: Bool
  public var showsLineNumbers: Bool
  public var highlights: [Range<String.Index>]
  public var currentHighlight: Int?

  @Environment(\.viewerSelection) private var selection
  @State private var lines: CodeLines?

  public init(
    text: String, language: CodeLanguage? = nil, wrap: Bool = false, showsLineNumbers: Bool = true,
    highlights: [Range<String.Index>] = [], currentHighlight: Int? = nil
  ) {
    self.text = text
    self.language = language
    self.wrap = wrap
    self.showsLineNumbers = showsLineNumbers
    self.highlights = highlights
    self.currentHighlight = currentHighlight
    _lines = State(initialValue: text.utf8.count < 100_000 ? CodeLines(text) : nil)
  }

  public var body: some View {
    Group {
      if let lines, lines.text == text {
        #if os(iOS)
          if let selection {
            ViewerSource(lines: lines, code: self, selection: selection)
          } else {
            content(lines)
          }
        #else
          content(lines)
        #endif
      } else {
        LoadingIndicator().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .task(id: text) {
      guard lines?.text != text else { return }
      let source = text
      lines = await Task.detached { CodeLines(source) }.value
    }
  }

  private func content(_ lines: CodeLines) -> some View {
    let digits = String(max(lines.count, 1)).count
    let pageCount = (lines.count + Self.pageSize - 1) / Self.pageSize
    let byLine = highlightsByLine(lines)
    let currentLine = currentHighlight.flatMap { highlights.indices.contains($0) ? $0 : nil }
      .map { lines.lineIndex(containing: highlights[$0].lowerBound) }
    let highlighted = language != nil && text.utf8.count <= CodeHighlighter.sizeLimit
    let axes: Axis.Set = wrap ? .vertical : [.horizontal, .vertical]
    return ScrollViewReader { proxy in
      ScrollView(axes) {
        LazyVStack(alignment: .leading, spacing: 0) {
          ForEach(0..<pageCount, id: \.self) { page in
            CodePage(
              lines: lines, page: page, language: highlighted ? language : nil, wrap: wrap,
              digits: showsLineNumbers ? digits : nil, matches: byLine, currentMatch: currentHighlight,
              highlights: highlights
            )
            .id(Page(index: page))
          }
        }
        .padding(.vertical, 8)
        .textSelection(.enabled)
        #if os(iOS)
          .background { CodeScrollBoundary() }
        #endif
      }
      .scrollEdgeFade(axes)
      // A file shorter or narrower than the view starts at its top leading corner, not in the middle.
      .defaultScrollAnchor(.topLeading)
      // Code keeps its own order under a right-to-left interface: lines start at the left, numbers before code.
      .environment(\.layoutDirection, .leftToRight)
      .onChange(of: currentLine, initial: true) { _, line in
        guard let line else { return }
        // The line's row may not exist yet: go to its page first, then to the row once the page has drawn.
        proxy.scrollTo(Page(index: line / Self.pageSize), anchor: .top)
        Task {
          try? await Task.sleep(for: .milliseconds(60))
          proxy.scrollTo(line, anchor: .center)
        }
      }
    }
  }

  /// The indices into `highlights` of the matches that touch each line.
  private func highlightsByLine(_ lines: CodeLines) -> [Int: [Int]] {
    var byLine: [Int: [Int]] = [:]
    for (index, range) in highlights.enumerated() {
      let first = lines.lineIndex(containing: range.lowerBound)
      let last = lines.lineIndex(containing: range.upperBound)
      for line in first...max(first, last) { byLine[line, default: []].append(index) }
    }
    return byLine
  }

  struct Page: Hashable { var index: Int }
}

/// One page of a `CodeView`: its lines as rows, coloured once the highlighter has run on the page.
private struct CodePage: View {
  var lines: CodeLines
  var page: Int
  var language: CodeLanguage?
  var wrap: Bool
  /// The digits of the widest line number, `nil` without line numbers.
  var digits: Int?
  var matches: [Int: [Int]]
  var currentMatch: Int?
  var highlights: [Range<String.Index>]

  @State private var colored: [AttributedString] = []
  @Environment(\.colorScheme) private var scheme

  private var lineRange: Range<Int> {
    let start = page * CodeView.pageSize
    return start..<min(start + CodeView.pageSize, lines.count)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(lineRange, id: \.self) { index in
        CodeRow(
          number: digits == nil ? nil : index + 1, digits: digits ?? 0, text: styled(index), wrap: wrap
        )
        .id(index)
      }
    }
    .task(id: ColorKey(language: language, dark: scheme == .dark, text: lines.text)) {
      guard let language else {
        colored = []
        return
      }
      let source = lines
      let range = lineRange
      let dark = scheme == .dark
      colored = await Task.detached(priority: .userInitiated) {
        var block = ""
        for index in range {
          block += source.line(index)
          block += "\n"
        }
        return CodeHighlighter.lines(of: CodeHighlighter.shared.highlight(block, language: language, dark: dark))
      }.value
    }
  }

  private struct ColorKey: Hashable {
    var language: CodeLanguage?
    var dark: Bool
    var text: String
  }

  /// The row's text: coloured when the page has been highlighted, with the find matches over it.
  private func styled(_ index: Int) -> AttributedString {
    let offset = index - lineRange.lowerBound
    var attributed =
      colored.indices.contains(offset) ? colored[offset] : AttributedString(String(lines.line(index)))
    for match in matches[index] ?? [] {
      let range = highlights[match]
      let line = lines.ranges[index]
      let from = lines.text.distance(from: line.lowerBound, to: max(range.lowerBound, line.lowerBound))
      let to = lines.text.distance(from: line.lowerBound, to: min(range.upperBound, line.upperBound))
      let characters = attributed.characters
      guard to > from, from < characters.count else { continue }
      let start = characters.index(characters.startIndex, offsetBy: from)
      let end = characters.index(characters.startIndex, offsetBy: min(to, characters.count))
      attributed[start..<end].backgroundColor = match == currentMatch ? .orange.opacity(0.6) : .yellow.opacity(0.4)
    }
    return attributed
  }
}

/// A line: its number in a gutter sized for the widest number, then its text.
private struct CodeRow: View {
  var number: Int?
  var digits: Int
  var text: AttributedString
  var wrap: Bool

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      if let number {
        ZStack(alignment: .trailing) {
          Text(verbatim: String(repeating: "8", count: digits)).hidden()
          Text(verbatim: String(number)).foregroundStyle(.tertiary)
        }
        .accessibilityHidden(true)
      }
      if wrap {
        Text(text.characters.isEmpty ? AttributedString(" ") : text)
          .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        Text(text.characters.isEmpty ? AttributedString(" ") : text)
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
      }
    }
    .font(.system(.footnote, design: .monospaced))
    .padding(.horizontal, 10)
  }
}
