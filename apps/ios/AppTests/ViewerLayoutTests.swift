import Foundation
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ViewerLayoutTests {
  private static let width: CGFloat = 360
  private static let longPath = String(repeating: "Sources/Features/Viewer/", count: 8) + "f.txt"

  @Test(arguments: [
    "--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+kept\n",
    "--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-kept\n",
  ])
  func aPatchWithOnlyOneSideCannotSwitchLayout(_ body: String) throws {
    let patch = UnifiedPatch(parsing: "diff --git a/f b/f\n" + body)
    try #require(patch.sections.first?.hunks.first?.lines.count == 1)
    #expect(!patch.hasBothSides)
  }

  @Test func contextMakesBothSidesAvailableEvenWhenOnlyLinesAreAdded() {
    let patch = UnifiedPatch(parsing: "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1,2 @@\n kept\n+added\n")
    #expect(patch.hasBothSides)
  }

  @Test func splitRowsPairReplacementsOnlyWithinEachRun() throws {
    let patch = UnifiedPatch(
      parsing: """
        diff --git a/f b/f
        --- a/f
        +++ b/f
        @@ -1,6 +1,6 @@
         before
        -old a
        -old b
        +new a
         hinge
        -old c
        +new c
        +new d
         after

        """)
    let hunk = try #require(patch.sections.first?.hunks.first)
    #expect(patch.hasBothSides)
    #expect(
      DiffPair.rows(hunk.lines) == [
        .init(old: 0, new: 0),
        .init(old: 1, new: 3),
        .init(old: 2, new: nil),
        .init(old: 4, new: 4),
        .init(old: 5, new: 6),
        .init(old: nil, new: 7),
        .init(old: 8, new: 8),
      ])
  }

  @Test func splitRowsPairAnAdditionFollowedByARemoval() {
    let lines: [UnifiedPatch.Line] = [
      .init(kind: .added, text: "new", oldNumber: nil, newNumber: 15),
      .init(kind: .removed, text: "old", oldNumber: 9, newNumber: nil),
    ]
    #expect(DiffPair.rows(lines) == [.init(old: 1, new: 0)])
  }

  enum Surface: CaseIterable, Sendable { case diff, code, selectableCode }

  @Test(arguments: Surface.allCases)
  func unwrappedCodePansWithoutBouncingOnEitherSide(_ surface: Surface) async throws {
    let line = String(repeating: "long text ", count: 30)
    let view: AnyView
    switch surface {
    case .diff:
      let patch = UnifiedPatch(parsing: "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+\(line)\n")
      view = AnyView(DiffView(patch, wrap: false, hasFileSummary: true))
    case .code:
      view = AnyView(CodeView(text: line, wrap: false))
    case .selectableCode:
      view = AnyView(
        CodeView(text: line, wrap: false)
          .environment(\.viewerSelection, ViewerSelection(title: "Quote", selectAll: "Select all")))
    }
    let host = HostedView(view, side: Self.width)
    _ = await drawn(host.window)
    func overflowing() -> [UIScrollView] {
      views(host.window).compactMap { $0 as? UIScrollView }.filter { $0.contentSize.width > $0.bounds.width + 1 }
    }
    await eventually { !overflowing().isEmpty }
    let scroller = try #require(overflowing().first)
    #expect(scroller.isScrollEnabled)
    #expect(!scroller.bouncesHorizontally)
    #expect(scroller.bouncesVertically)
  }

  @Test func aLongPathStaysOnOneLineBesideTheFileSize() {
    func height(_ path: String) -> CGFloat {
      let view = ViewerHeader(path: path, size: 120, notes: []).dynamicTypeSize(.large)
      return UIHostingController(rootView: view)
        .sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude)).height
    }
    #expect(height(Self.longPath) == height("f.txt"))
  }

  @Test func anOverflowingPathShowsItsFilenameAndFadesAtTheLeadingEdge() async throws {
    let prefix = String(repeating: "MMMMMM/", count: 25)
    let first = try await pathPicture(prefix + String(repeating: "M", count: 21) + ".swift")
    let second = try await pathPicture(prefix + String(repeating: "_", count: 21) + ".swift")

    func ink(_ picture: Picture, in columns: Range<Int>) -> Double {
      columns.reduce(0) { total, x in
        total
          + (0..<picture.height).reduce(0) { sum, y in
            let (red, green, blue) = Picture.components(picture[x, y])
            return sum + 1 - max(red, green, blue)
          }
      }
    }

    let middle = ink(first, in: 140..<164)
    let filenameArea = 280..<304
    let nearEnd = ink(first, in: filenameArea)
    let atStart = ink(first, in: 36..<60)
    try #require(middle > 0)
    #expect(atStart > 0 && atStart < middle * 0.8)
    #expect(nearEnd > middle * 0.6)
    #expect(ink(first, in: 320..<344) > 0)

    // Only the filename changes. Its wide letters and underscores have different ink coverage at the right.
    let underscoreInk = ink(second, in: filenameArea)
    #expect(underscoreInk > 0 && underscoreInk < nearEnd * 0.75)
  }

  private func pathPicture(_ path: String) async throws -> Picture {
    let host = HostedView(
      ViewerHeader(path: path, size: nil, notes: [])
        .environment(\.layoutDirection, .leftToRight)
        .dynamicTypeSize(.large),
      side: Self.width)
    defer { withExtendedLifetime(host) {} }
    try await frameEnds()
    return try #require(Picture(await drawn(host.window)))
  }

  @Test func theChangeCountsStayAtTheRightEdgeOnOneLineWithThePath() async throws {
    let short = try await countBounds("f.txt")
    let long = try await countBounds(Self.longPath)
    #expect(short.maxX > Self.width - 20)
    #expect(long == short)
  }

  private func countBounds(_ path: String) async throws -> CGRect {
    typealias F = ProtocolFixtures
    let side: F.Fields = [
      "state": "present", "path": path, "kind": "file",
      "source": ["kind": "live", "root_id": "root", "version": "v1"] as F.Fields,
    ]
    let entry = try JSONDecoder().decode(
      ControlOutput.ChangeEntry.self,
      from: Data(
        F.frame([
          "group": "unstaged", "old": side, "new": side, "stats": ["added": 12, "removed": 34] as F.Fields,
        ]).utf8))
    let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d") { _ in }, errors: ErrorCenter())
    let git = GitModel(client: client, project: "p", source: ProjectSourceModel(client: client, project: "p"))
    let viewer = ChangeViewerModel(
      client: client, project: "p", item: ChangeItems.item(entry), origin: .worktree(nil))
    let view = ChangeBody(client: client, git: git, viewer: viewer, wrap: true, imageFailed: false, open: { _ in })
      .environment(\.localizer, Localizer(language: "en"))
      .environment(\.layoutDirection, .leftToRight)
      .dynamicTypeSize(.large)
    let host = HostedView(view, side: Self.width)
    defer { withExtendedLifetime(host) {} }
    let picture = try #require(Picture(await drawn(host.window)))
    let removed = picture.bounds(where: Picture.isRed)
    let added = picture.bounds(where: Picture.isGreen)
    try #require(!removed.isEmpty && !added.isEmpty)
    return removed.union(added)
  }
}
