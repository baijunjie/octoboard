import SwiftUI
import Testing

@testable import OctoboardFeatures

/// The widths a table's columns take at the width the table is given.
@Suite struct TableLayoutTests {
  struct Case: Sendable {
    /// Nil asks for the table's ideal width.
    var width: CGFloat?
    /// The least each column can have, and what its text would take on one line.
    var narrowest: [CGFloat]
    var widest: [CGFloat]
    var widths: [CGFloat]
    var wide = false
  }

  @Test(arguments: [
    // The ideal width is the least the columns can have, and a table given less than that keeps it and scrolls.
    Case(width: nil, narrowest: [100, 90], widest: [300, 90], widths: [100, 90]),
    Case(width: .infinity, narrowest: [100, 90], widest: [300, 90], widths: [100, 90]),
    Case(width: 150, narrowest: [100, 90], widest: [300, 90], widths: [100, 90]),
    // A table in a scroll view takes what its text does on one line.
    Case(width: nil, narrowest: [100, 90], widest: [300, 90], widths: [300, 90], wide: true),
    // Given more, the columns fill it exactly.
    Case(width: 361, narrowest: [90, 90], widest: [320, 90], widths: [271, 90]),
    Case(width: 300, narrowest: [100, 100], widest: [100, 300], widths: [100, 200]),
    Case(width: 400, narrowest: [100, 100], widest: [100, 300], widths: [100, 300]),
    Case(width: 800, narrowest: [100, 100], widest: [100, 300], widths: [200, 600]),
  ])
  func theColumnsShareTheWidth(_ table: Case) {
    let layout = TableLayout(columns: table.widths.count, least: 90, most: 320, padding: 10, wide: table.wide)
    let widths = layout.widths(table.width, TableLayout.Cache(narrowest: table.narrowest, widest: table.widest))
    #expect(widths.count == table.widths.count)
    #expect(zip(widths, table.widths).allSatisfy { abs($0 - $1) < 0.001 }, "\(widths)")
  }
}
