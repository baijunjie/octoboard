import Foundation
import OctoboardProtocol

/// How a page's table reads on the screen: its columns' alignment, its rows sorted by a column and narrowed by a
/// filter ("Tables" in `docs/product/report-page-components.md`). Sorting and filtering change only what is shown.
public enum ReportTable {
  public typealias Cell = ControlOutput.CellValue

  public struct Sorting: Equatable, Sendable {
    public var column: Int
    public var descending: Bool

    public init(column: Int, descending: Bool = false) {
      self.column = column
      self.descending = descending
    }
  }

  /// Pressing a column header: sorts by it ascending, and pressing it again reverses the order.
  public static func pressing(column: Int, current: Sorting?) -> Sorting {
    Sorting(column: column, descending: current?.column == column && current?.descending == false)
  }

  /// The words of a cell in the UI's language: a number grouped for it, a boolean as its word for yes or no.
  public static func text(of cell: Cell, locale: Locale, yes: String, no: String) -> String {
    switch cell {
    case .string(let text): return text
    case .bool(let flag): return flag ? yes : no
    case .number(let number):
      let formatter = NumberFormatter()
      formatter.locale = locale
      formatter.numberStyle = .decimal
      formatter.maximumFractionDigits = 20
      return formatter.string(from: NSNumber(value: number)) ?? String(number)
    }
  }

  /// A cell as it reads, which is what it is sorted and filtered by: a text without its Markdown marks.
  private static func read(_ cell: Cell) -> Cell {
    if case .string(let text) = cell { .string(TextMarkdown.withoutMarks(text)) } else { cell }
  }

  /// Whether each column sits at the end: where the page says so, else when its non-empty cells are all numbers.
  public static func alignsAtEnd(_ table: ControlOutput.Component.Table) -> [Bool] {
    table.columns.enumerated().map { index, column in
      switch column.align {
      case .end: return true
      case .start: return false
      default:
        let cells = table.rows.compactMap { $0.indices.contains(index) ? $0[index] : nil }
        return !cells.isEmpty && cells.allSatisfy { if case .number = $0 { true } else { false } }
      }
    }
  }

  /// Which group a value sorts in, so a column of mixed values keeps them together: numbers, then text, then booleans.
  private static func rank(_ cell: Cell) -> Int {
    switch cell {
    case .number: 0
    case .string: 1
    case .bool: 2
    }
  }

  private static func compare(_ a: Cell, _ b: Cell, locale: Locale) -> ComparisonResult {
    if rank(a) != rank(b) { return rank(a) < rank(b) ? .orderedAscending : .orderedDescending }
    switch (a, b) {
    case (.number(let x), .number(let y)): return x < y ? .orderedAscending : x > y ? .orderedDescending : .orderedSame
    case (.string(let x), .string(let y)): return x.compare(y, options: [.numeric], range: nil, locale: locale)
    case (.bool(let x), .bool(let y)): return x == y ? .orderedSame : (!x ? .orderedAscending : .orderedDescending)
    default: return .orderedSame
    }
  }

  /// The rows' indices in the order shown: sorted by `sorting` (an empty cell last whichever way it goes, rows that tie
  /// keeping the order given), then narrowed to the rows with a cell containing `query` as shown or as given,
  /// whatever the letter case.
  public static func shownRows(
    of table: ControlOutput.Component.Table, sorting: Sorting?, query: String, locale: Locale, yes: String, no: String
  ) -> [Int] {
    var order = Array(table.rows.indices)
    if (table.sortable ?? true), let sorting {
      let sign = sorting.descending ? -1 : 1
      func cell(_ row: Int) -> Cell? {
        let cells = table.rows[row]
        return cells.indices.contains(sorting.column) ? cells[sorting.column].map(read) : nil
      }
      let keys = table.rows.indices.map(cell)
      order.sort { a, b in
        switch (keys[a], keys[b]) {
        case (nil, nil): return a < b
        case (nil, _?): return false
        case (_?, nil): return true
        case (let x?, let y?):
          let result = compare(x, y, locale: locale)
          if result == .orderedSame { return a < b }
          return (result == .orderedAscending ? -1 : 1) * sign < 0
        }
      }
    }
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(with: locale)
    guard !needle.isEmpty, table.filterable ?? true else { return order }
    return order.filter { row in
      table.rows[row].contains { cell in
        guard let cell = cell.map(read) else { return false }
        let given: String
        switch cell {
        case .string(let text): given = text
        case .bool(let flag): given = String(flag)
        case .number(let number): given = String(number)
        }
        return [text(of: cell, locale: locale, yes: yes, no: no), given].contains {
          $0.lowercased(with: locale).contains(needle)
        }
      }
    }
  }
}
