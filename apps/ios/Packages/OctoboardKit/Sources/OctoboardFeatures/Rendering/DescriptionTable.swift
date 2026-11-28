import OctoboardClient
import SwiftUI

/// A description's table: as wide as the text, or, where its columns need more, scrolling sideways in it with its edges
/// faded, the text around it staying in place.
struct DescriptionTable: View {
  var rows: [[[TextMarkdown.Inline]]]
  var alignment: [TextMarkdown.ColumnAlignment?]
  var links: Bool
  @ScaledMetric(relativeTo: .body) private var least = 96.0
  @ScaledMetric(relativeTo: .body) private var most = 320.0
  @Environment(\.layoutDirection) private var direction
  private static let padding: CGFloat = 8

  var body: some View {
    // The table's ideal width is the least it can do with.
    ViewThatFits(in: .horizontal) {
      table
      ScrollView(.horizontal) { table }.scrollEdgeFade(.horizontal)
    }
  }

  private var table: some View {
    TableLayout(columns: alignment.count, least: least, most: most, padding: Self.padding) {
      ForEach(Array(rows.enumerated()), id: \.offset) { row, cells in
        ForEach(Array(cells.enumerated()), id: \.offset) { column, nodes in
          let edge = edge(alignment[column])
          TextMarkdownParagraph(nodes: nodes, links: links)
            .bold(row == 0)
            .multilineTextAlignment(edge.text)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Self.padding).padding(.vertical, 6)
            .layoutValue(key: TableAlignment.self, value: edge.cell)
        }
      }
      // Each column's words, a line each: as wide as the least width the column can have. Drawn nowhere, only measured.
      ForEach(Array(alignment.indices), id: \.self) { column in
        TableWords(cells: rows.map { $0[column] })
      }
      ForEach(Array(rows.indices), id: \.self) { _ in Divider() }
    }
  }

  private func edge(_ alignment: TextMarkdown.ColumnAlignment?) -> (text: TextAlignment, cell: HorizontalAlignment) {
    switch alignment {
    case nil: (.leading, .leading)
    case .center: (.center, .center)
    case .left: direction == .rightToLeft ? (.trailing, .trailing) : (.leading, .leading)
    case .right: direction == .rightToLeft ? (.leading, .leading) : (.trailing, .trailing)
    }
  }
}
