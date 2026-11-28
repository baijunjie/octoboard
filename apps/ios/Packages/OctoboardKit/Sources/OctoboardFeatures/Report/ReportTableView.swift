import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// `table`: a caption, a filter field, and a grid of rows sorted by the column whose header was pressed. A table wider
/// than the page scrolls sideways inside its frame. Sorting and filtering change only what is shown, so they work on a
/// read-only page too.
struct ReportTableView: View {
  var table: ControlOutput.Component.Table
  @State private var sorting: ReportTable.Sorting?
  @State private var query = ""
  @Environment(\.localizer) private var l

  var body: some View {
    let yes = l.shared("report.yes")
    let no = l.shared("report.no")
    let rows = ReportTable.shownRows(of: table, sorting: sorting, query: query, locale: l.locale, yes: yes, no: no)
    let atEnd = ReportTable.alignsAtEnd(table)
    let name = table.caption ?? l.shared("report.table.label")
    VStack(alignment: .leading, spacing: 6) {
      if let caption = table.caption {
        Text(verbatim: caption).font(.caption.weight(.medium)).foregroundStyle(.secondary)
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
      ScrollView(.horizontal) {
        VStack(alignment: .leading, spacing: 0) {
          Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
            GridRow {
              ForEach(Array(table.columns.enumerated()), id: \.offset) { index, column in
                header(column, index: index, atEnd: atEnd[index], name: name)
              }
            }
            .background(.quaternary.opacity(0.6))
            Divider().gridCellUnsizedAxes(.horizontal).gridCellColumns(max(table.columns.count, 1))
            ForEach(rows, id: \.self) { row in
              GridRow {
                ForEach(Array(table.columns.indices), id: \.self) { index in
                  let cell = table.rows[row].indices.contains(index) ? table.rows[row][index] : nil
                  Text(verbatim: cell.map { ReportTable.text(of: $0, locale: l.locale, yes: yes, no: no) } ?? "")
                    .font(.footnote)
                    .monospacedDigit()
                    .multilineTextAlignment(atEnd[index] ? .trailing : .leading)
                    .padding(.horizontal, 10).padding(.vertical, 7)
                    .frame(minWidth: 90, maxWidth: 320, alignment: atEnd[index] ? .trailing : .leading)
                    .gridColumnAlignment(atEnd[index] ? .trailing : .leading)
                }
              }
              Divider().gridCellUnsizedAxes(.horizontal).gridCellColumns(max(table.columns.count, 1))
            }
          }
          if rows.isEmpty {
            Text(verbatim: l.shared("report.table.noMatch"))
              .font(.footnote).foregroundStyle(.secondary).padding(12)
          }
        }
      }
      .background(.background, in: RoundedRectangle(cornerRadius: 8))
      .clipShape(RoundedRectangle(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator, lineWidth: 0.5))
    }
  }

  @ViewBuilder private func header(_ column: ControlOutput.TableColumn, index: Int, atEnd: Bool, name: String)
    -> some View
  {
    let active = sorting?.column == index
    let label = HStack(spacing: 4) {
      Text(verbatim: column.label).font(.footnote.weight(.semibold))
      if table.sortable ?? true {
        Image(
          systemName: active ? (sorting?.descending == true ? "arrow.down" : "arrow.up") : "chevron.up.chevron.down"
        )
        .font(.caption2)
        .foregroundStyle(active ? Color.primary : .secondary)
      }
    }
    .padding(.horizontal, 10).padding(.vertical, 8)
    .frame(minWidth: 90, maxWidth: 320, alignment: atEnd ? .trailing : .leading)
    if table.sortable ?? true {
      Button {
        sorting = ReportTable.pressing(column: index, current: sorting)
      } label: {
        label
      }
      .buttonStyle(.plain)
      .accessibilityLabel(l.shared("report.table.sortNamed", l.isolated(column.label), l.isolated(name)))
      .accessibilityAddTraits(active ? .isSelected : [])
    } else {
      label
    }
  }
}
