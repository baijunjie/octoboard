import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A report's table at the width of an iPhone's page: it scrolls sideways only where its columns cannot fit, and its
/// rows are as tall as their text.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ReportTableViewTests {
  private let width: CGFloat = 361
  private let long = String(repeating: "Move every saved device over to the new storage before the release. ", count: 4)

  @Test(arguments: [
    "Upgrade from the 1.3 release",
    // Longer than the page on one line.
    "Move the saved devices over to the new storage before the release",
  ])
  func aTableWhoseColumnsFitDoesNotScroll(_ item: String) async {
    let host = HostedView(view(["Item", "Count"], [[.string(item), .number(120)]]), side: width)
    _ = await drawn(host.window)
    #expect(overflowing(host).isEmpty)
  }

  @Test func aTableThatNeedsMoreThanThePageScrolls() async {
    let columns = (1...6).map { "Column \($0)" }
    let host = HostedView(view(columns, [columns.map { .string($0) }]), side: width)
    _ = await drawn(host.window)
    // A regression ends at the time limit.
    await eventually { !overflowing(host).isEmpty }
    #expect(!overflowing(host).isEmpty)
  }

  @Test func aRowWithALongCellIsAsTallAsAllItsLines() {
    // The only column is as wide as the table, and its text that less the cell's 10 points on either side.
    let lines = textHeight(long, width: width - 20) - textHeight("x", width: width - 20)
    #expect(lines > 30)
    let grown = height(view(["Note"], [[.string(long)]])) - height(view(["Note"], [[.string("x")]]))
    #expect(abs(grown - lines) < 1, "grew \(grown), the text \(lines)")
    // Beside another column the text has less room, so no fewer lines.
    let beside =
      height(view(["Note", "Count"], [[.string(long), .number(120)]]))
      - height(view(["Note", "Count"], [[.string("x"), .number(120)]]))
    #expect(beside > lines - 1, "grew \(beside), the text at least \(lines)")
  }

  private func view(_ columns: [String], _ rows: [[ControlOutput.CellValue?]]) -> ReportTableView {
    ReportTableView(
      table: ControlOutput.Component.Table(
        columns: columns.map { ControlOutput.TableColumn(label: $0) }, rows: rows, filterable: false))
  }

  private func height(_ view: some View) -> CGFloat {
    UIHostingController(rootView: view)
      .sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
  }

  /// The height of a cell's text on its own, wrapped at `width`.
  private func textHeight(_ text: String, width: CGFloat) -> CGFloat {
    UIHostingController(
      rootView: InlineMarkdownText(text, links: true)
        .font(.footnote.monospacedDigit())
        .fixedSize(horizontal: false, vertical: true)
        .frame(width: width, alignment: .leading)
    )
    .sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
  }

  /// The views in the window that have more to scroll sideways to.
  private func overflowing(_ host: HostedView) -> [UIScrollView] {
    views(host.window).compactMap { $0 as? UIScrollView }.filter { $0.contentSize.width > $0.bounds.width + 1 }
  }
}
