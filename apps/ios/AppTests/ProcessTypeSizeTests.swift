import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

/// A process's command, directory and facts are all written in the footnote style, at any text size, wherever one is
/// listed. Each is measured by what a line of it adds to the height of its view.
@MainActor
@Suite struct ProcessTypeSizeTests {
  private let sizes: [DynamicTypeSize] = [.large, .xxxLarge, .accessibility1, .accessibility5]

  @Test func theCardWritesTheCommandWholeAndTheDirectoryAtOneSize() {
    for size in sizes {
      let short = height(ProcessSummary(tree: tree(command: lines(2), cwd: lines(2))), size)
      let longCommand = height(ProcessSummary(tree: tree(command: lines(12), cwd: lines(2))), size)
      let longDirectory = height(ProcessSummary(tree: tree(command: lines(2), cwd: lines(12))), size)
      let command = added(from: 2, to: 12, .footnote.monospaced(), size)
      let directory = added(from: 2, to: 12, .footnote, size)
      #expect(abs(longCommand - short - command) <= 1, "\(size)")
      #expect(abs(longDirectory - short - directory) <= 1, "\(size)")
    }
  }

  @Test func theFactsAreAsLargeAsTheDirectory() {
    for size in sizes {
      let facts = height(ProcessFacts(tree: tree(), now: .now), size)
      #expect(abs(facts - height(Text(verbatim: "1").font(.footnote), size)) <= 1, "\(size)")
    }
  }

  @Test func theArchiveListWritesTheCommandAndTheDirectoryAtOneSize() {
    for size in sizes {
      let one = height(ProcessLabel(tree: tree(command: lines(1), cwd: nil)), size)
      let two = height(ProcessLabel(tree: tree(command: lines(2), cwd: nil)), size)
      let withDirectory = height(ProcessLabel(tree: tree(command: lines(1), cwd: "/p")), size)
      #expect(abs(two - one - added(from: 1, to: 2, .footnote.monospaced(), size)) <= 1, "\(size)")
      let directory = height(Text(verbatim: "/p").font(.footnote), size)
      #expect(abs(withDirectory - one - 2 - directory) <= 1, "\(size)")
    }
  }

  @Test func theOverviewWritesTheWorkspaceNameAtTheSizeOfTheDetails() {
    for size in sizes {
      let alone = height(ProcessRowLabel(row: row(workspace: nil)), size)
      let withWorkspace = height(ProcessRowLabel(row: row(workspace: "Main")), size)
      let workspace = height(Text(verbatim: "Main").font(.footnote), size)
      #expect(abs(withWorkspace - alone - 2 - workspace) <= 1, "\(size)")
    }
  }

  private func lines(_ count: Int) -> String {
    Array(repeating: "node", count: count).joined(separator: "\n")
  }

  private func tree(command: String = "node", cwd: String? = "/p") -> ControlOutput.ProcessTree {
    ControlOutput.ProcessTree(
      id: "t", kept: false, command: command, cwd: cwd, cwdMissing: false, startedAt: 0, processCount: 2,
      memoryBytes: 1_000_000, ports: [3000], keepable: true)
  }

  private func row(workspace: String?) -> ProcessRow {
    ProcessRow(owner: .project("p"), title: "Project", workspace: workspace, trees: 1, memoryBytes: 1_000_000)
  }

  /// What the lines past the first `from`, up to `to`, add to a text's height.
  private func added(from: Int, to: Int, _ font: Font, _ size: DynamicTypeSize) -> CGFloat {
    height(Text(verbatim: lines(to)).font(font), size) - height(Text(verbatim: lines(from)).font(font), size)
  }

  /// Measured wide enough that nothing wraps by itself.
  private func height(_ view: some View, _ size: DynamicTypeSize) -> CGFloat {
    UIHostingController(rootView: view.dynamicTypeSize(size))
      .sizeThatFits(in: CGSize(width: 4_000, height: 20_000)).height
  }
}
