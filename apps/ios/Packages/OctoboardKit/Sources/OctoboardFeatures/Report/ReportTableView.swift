import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// `table`: its caption as a title, a filter field, and a grid of rows sorted by the column whose header was pressed. A
/// table that needs more than the page's width scrolls sideways inside its frame. Sorting and filtering change only what
/// is shown, so they work on a read-only page too.
struct ReportTableView: View {
  var table: ControlOutput.Component.Table
  @State private var sorting: ReportTable.Sorting?
  @State private var query = ""
  @ScaledMetric(relativeTo: .footnote) private var least = 90.0
  @ScaledMetric(relativeTo: .body) private var iconSide = 13.0
  @ScaledMetric(relativeTo: .footnote) private var most = 320.0
  @Environment(\.localizer) private var l

  var body: some View {
    let yes = l.shared("report.yes")
    let no = l.shared("report.no")
    let rows = ReportTable.shownRows(of: table, sorting: sorting, query: query, locale: l.locale, yes: yes, no: no)
    let atEnd = ReportTable.alignsAtEnd(table)
    let name = table.caption.map(TextMarkdown.withoutMarks) ?? l.shared("report.table.label")
    VStack(alignment: .leading, spacing: Self.gap) {
      if table.caption != nil {
        // The table's title, drawn as a chart's is.
        Text(verbatim: name).font(.subheadline.weight(.semibold))
      }
      if table.filterable ?? true {
        TextField(l.shared("common.search"), text: $query)
          .textFieldStyle(.roundedBorder)
          .fieldName(l.shared("report.table.filterLabelNamed", l.isolated(name)))
        if !query.trimmingCharacters(in: .whitespaces).isEmpty {
          Text(verbatim: l.shared("report.table.count", l.number(rows.count), l.number(table.rows.count)))
            .font(.caption).foregroundStyle(.secondary)
        }
      }
      VStack(alignment: .leading, spacing: 0) {
        // The table's ideal width is the least it can do with.
        ViewThatFits(in: .horizontal) {
          grid(rows, atEnd: atEnd, name: name, yes: yes, no: no)
          // A scroll view takes no touch outside itself, so it reaches over the gap above the card with the headers' tap
          // areas; the card clips what is drawn, not what is tapped.
          ScrollView(.horizontal) {
            grid(rows, atEnd: atEnd, name: name, yes: yes, no: no, wide: true).padding(.top, Self.gap)
          }
          .scrollEdgeFade(.horizontal)
          .padding(.top, -Self.gap)
        }
        if rows.isEmpty {
          Text(verbatim: l.shared("report.table.noMatch"))
            .font(.footnote).foregroundStyle(.secondary).padding(12)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(.background, in: RoundedRectangle(cornerRadius: 8))
      .clipShape(RoundedRectangle(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator, lineWidth: 0.5))
    }
  }

  private func grid(_ rows: [Int], atEnd: [Bool], name: String, yes: String, no: String, wide: Bool = false)
    -> some View
  {
    TableLayout(columns: table.columns.count, least: least, most: most, padding: Self.padding, wide: wide) {
      ForEach(Array(table.columns.enumerated()), id: \.offset) { index, column in
        header(column, index: index, atEnd: atEnd[index], name: name)
      }
      ForEach(rows, id: \.self) { row in
        ForEach(Array(table.columns.indices), id: \.self) { index in
          text(of: cell(row, index), yes: yes, no: no)
            .multilineTextAlignment(atEnd[index] ? .trailing : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Self.padding).padding(.vertical, Self.cellInset)
            .layoutValue(key: TableAlignment.self, value: atEnd[index] ? .trailing : .leading)
        }
      }
      ForEach(Array(table.columns.enumerated()), id: \.offset) { index, column in
        TableWords(
          cells: [TextMarkdown.inline(column.label)] + rows.map { words(of: cell($0, index), yes: yes, no: no) },
          headerExtra: table.sortable ?? true ? Self.iconSpace + iconSide : 0)
      }
      ForEach(0...rows.count, id: \.self) { _ in Divider() }
      Rectangle().fill(.quaternary).zIndex(-1)
    }
    .font(.footnote.monospacedDigit())
  }

  private static let padding: CGFloat = 10
  /// Above and below a cell's text, where nothing takes a tap.
  private static let cellInset: CGFloat = 7
  /// Between the title, the search field and the card.
  private static let gap: CGFloat = 6
  private static let iconSpace: CGFloat = 4

  private func cell(_ row: Int, _ column: Int) -> ReportTable.Cell? {
    table.rows[row].indices.contains(column) ? table.rows[row][column] : nil
  }

  private func words(of cell: ReportTable.Cell?, yes: String, no: String) -> [TextMarkdown.Inline] {
    if case .string(let text)? = cell { return TextMarkdown.inline(text) }
    return [.text(plain(cell, yes: yes, no: no))]
  }

  private func plain(_ cell: ReportTable.Cell?, yes: String, no: String) -> String {
    cell.map { ReportTable.text(of: $0, locale: l.locale, yes: yes, no: no) } ?? ""
  }

  @ViewBuilder private func text(of cell: ReportTable.Cell?, yes: String, no: String) -> some View {
    if case .string(let text)? = cell {
      InlineMarkdownText(text, links: true)
    } else {
      Text(verbatim: plain(cell, yes: yes, no: no))
    }
  }

  @ViewBuilder private func header(_ column: ControlOutput.TableColumn, index: Int, atEnd: Bool, name: String)
    -> some View
  {
    let active = sorting?.column == index
    let label = HStack(spacing: Self.iconSpace) {
      InlineMarkdownText(column.label).font(.footnote.weight(.semibold))
        .multilineTextAlignment(atEnd ? .trailing : .leading)
      if table.sortable ?? true {
        let icon: LucideIcon = active ? (sorting?.descending == true ? .arrowDown : .arrowUp) : .chevronsUpDown
        icon.view(fixed: iconSide)
          .foregroundStyle(active ? Color.primary : .secondary)
      }
    }
    .padding(.horizontal, Self.padding).padding(.vertical, 8)
    // The whole cell sorts.
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: atEnd ? .topTrailing : .topLeading)
    if table.sortable ?? true {
      Button {
        sorting = ReportTable.pressing(column: index, current: sorting)
      } label: {
        label.contentShape(Rectangle()).touchTarget(TouchReach(above: Self.gap, below: Self.cellInset))
      }
      .buttonStyle(.plain)
      .accessibilityLabel(
        l.shared("report.table.sortNamed", l.isolated(TextMarkdown.withoutMarks(column.label)), l.isolated(name))
      )
      .accessibilityAddTraits(active ? .isSelected : [])
    } else {
      label
    }
  }
}
