import OctoboardClient
import SwiftUI

/// A column's words, a line each: as wide as the least width the column can have. Drawn nowhere, only measured.
/// `headerExtra` is what the header has beside its text.
struct TableWords: View {
  var cells: [[TextMarkdown.Inline]]
  var headerExtra: CGFloat = 0

  var body: some View {
    ZStack {
      ForEach(Array(Self.words(cells).enumerated()), id: \.offset) { Text($1).fixedSize() }
      if headerExtra > 0 {
        ZStack {
          ForEach(Array(Self.words(Array(cells.prefix(1))).enumerated()), id: \.offset) { Text($1).fixedSize() }
        }
        .padding(.trailing, headerExtra)
      }
    }
    .hidden().accessibilityHidden(true)
  }

  /// The words of a column's `cells`, the first its header, that may be wider than the least a column is: each once, in
  /// the font it is drawn in and on a line of its own. They come in pieces of a few lines, since the time a text takes to
  /// measure grows faster than its lines. Text written without spaces breaks anywhere.
  static func words(_ cells: [[TextMarkdown.Inline]]) -> [AttributedString] {
    var seen: Set<AttributedString> = []
    var pieces: [AttributedString] = []
    for (row, nodes) in cells.enumerated() {
      let cell = (row == 0 ? [.strong(nodes)] : nodes).styled(links: false)
      // A word may go on in another style.
      var word = AttributedString()
      func end() {
        defer { word = AttributedString() }
        guard word.characters.count > 3, seen.insert(word).inserted else { return }
        if (seen.count - 1) % 20 == 0 {
          pieces.append(word)
        } else {
          pieces[pieces.count - 1] += AttributedString("\n") + word
        }
      }
      for run in cell.runs {
        let parts = String(cell[run.range].characters).split(omittingEmptySubsequences: false) {
          $0.isWhitespace || $0.unicodeScalars.first!.value >= 0x2E80
        }
        for (index, part) in parts.enumerated() {
          if index > 0 { end() }
          if !part.isEmpty { word += AttributedString(String(part), attributes: run.attributes) }
        }
      }
      end()
    }
    return pieces
  }
}

/// How a cell stands in its column.
struct TableAlignment: LayoutValueKey {
  static let defaultValue = HorizontalAlignment.leading
}

/// Lays out a table's cells, given row by row, then the words of each column (`TableWords`) and a line for each row,
/// and after them, if there is one, the fill of the first row. Its ideal width is the least its columns can have; given
/// more, they share it by what their text would take on one line.
struct TableLayout: Layout {
  var columns: Int
  /// The least and the most a column is wide, unless a word needs more.
  var least: CGFloat
  var most: CGFloat
  /// What a cell has on either side of its text.
  var padding: CGFloat
  /// Whether the table's ideal width is what its text takes on one line, up to `most` a column, and not the least: in a
  /// scroll view, where width costs less than rows made tall by a column out of sight.
  var wide = false

  struct Cache {
    var narrowest: [CGFloat] = []
    var widest: [CGFloat] = []
  }

  private func rows(_ subviews: Subviews) -> Int { columns == 0 ? 0 : (subviews.count - columns) / (columns + 1) }

  func makeCache(subviews: Subviews) -> Cache { measure(subviews) }
  func updateCache(_ cache: inout Cache, subviews: Subviews) { cache = measure(subviews) }

  private func measure(_ subviews: Subviews) -> Cache {
    let rows = rows(subviews)
    var cache = Cache()
    for column in 0..<columns {
      let word = subviews[rows * columns + column].sizeThatFits(.unspecified).width + 2 * padding
      let narrowest = min(max(word.rounded(.up), least), most)
      let widest = (0..<rows).map { subviews[$0 * columns + column].sizeThatFits(.unspecified).width }.max() ?? 0
      cache.narrowest.append(narrowest)
      cache.widest.append(min(max(widest.rounded(.up), narrowest), most))
    }
    return cache
  }

  /// The columns' widths in a table `width` wide.
  func widths(_ width: CGFloat?, _ cache: Cache) -> [CGFloat] {
    let least = cache.narrowest.reduce(0, +)
    guard let width, width.isFinite, width > least else { return wide ? cache.widest : cache.narrowest }
    let most = cache.widest.reduce(0, +)
    if width >= most { return cache.widest.map { $0 * width / max(most, 1) } }
    let share = (width - least) / max(most - least, 1)
    return zip(cache.narrowest, cache.widest).map { $0 + ($1 - $0) * share }
  }

  private func heights(_ widths: [CGFloat], _ subviews: Subviews) -> [CGFloat] {
    (0..<rows(subviews)).map { row in
      (0..<columns).map { column in
        subviews[row * columns + column].sizeThatFits(ProposedViewSize(width: widths[column], height: nil)).height
      }.max() ?? 0
    }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
    let widths = widths(proposal.width, cache)
    return CGSize(width: widths.reduce(0, +), height: heights(widths, subviews).reduce(0, +))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
    let widths = widths(bounds.width, cache)
    let heights = heights(widths, subviews)
    var y = bounds.minY
    for (row, height) in heights.enumerated() {
      var x = bounds.minX
      for column in 0..<columns {
        let cell = subviews[row * columns + column]
        let size = ProposedViewSize(width: widths[column], height: height)
        switch cell[TableAlignment.self] {
        case .center: cell.place(at: CGPoint(x: x + widths[column] / 2, y: y), anchor: .top, proposal: size)
        case .trailing: cell.place(at: CGPoint(x: x + widths[column], y: y), anchor: .topTrailing, proposal: size)
        default: cell.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: size)
        }
        x += widths[column]
      }
      y += height
      // The last row needs no line under it.
      let line = subviews[rows(subviews) * columns + columns + row]
      line.place(
        at: CGPoint(x: bounds.minX, y: y), anchor: .bottomLeading,
        proposal: ProposedViewSize(width: row == heights.count - 1 ? 0 : bounds.width, height: nil))
    }
    for column in 0..<columns {
      subviews[rows(subviews) * columns + column].place(at: bounds.origin, proposal: .zero)
    }
    let fill = heights.count * (columns + 1) + columns
    if fill < subviews.count {
      let size = ProposedViewSize(width: bounds.width, height: heights.first ?? 0)
      subviews[fill].place(at: bounds.origin, proposal: size)
    }
  }
}
