import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures
private typealias X = FilesFixture

/// Both sides of the change, as the daemon lists and reads them.
private let side: F.Fields = X.present("a.png", source: X.live("v1"))

/// A reply the scripted daemon keeps back until the test lets it go, so a read can be seen in flight.
private final class HeldReply: @unchecked Sendable {
  private let lock = NSLock()
  private var held: (@Sendable () -> Void)?

  func keep(_ send: @escaping @Sendable () -> Void) { lock.withLock { held = send } }

  /// Whether a reply is being kept back.
  var isHolding: Bool { lock.withLock { held != nil } }

  func release() { lock.withLock { held }?() }
}

/// A change with no lines to draw reads its file whole and shows it by its kind ("A change with no lines to draw shows
/// the file itself" in `docs/product/project-pane-git-change-viewer.md`), against a scripted daemon.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ChangeWholeFileTests {

  /// A daemon that answers the change's read with `patch` (empty unless given) and its bodies read with `old` and `new`,
  /// or with `refusal`, or not at all until `hold` is released.
  private func client(
    old: F.Fields = X.textFile("same"), new: F.Fields = X.textFile("same"), refusal: String? = nil,
    patch: String? = "", group: String = "staged", sides: (old: F.Fields, new: F.Fields) = (side, side),
    hold: HeldReply? = nil
  ) async -> DeviceClient {
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot())
      connection.setOnBrowse { request, connection in
        guard let id = request.id else { return }
        switch request.body {
        case .readProjectChange:
          connection.deliver(
            F.frame([
              "type": "project_change", "id": id, "project": "p", "worktree": NSNull(), "group": group,
              "head": "h", "old": sides.old, "new": sides.new,
              "patch": patch.map { X.textFile($0) as any Sendable } ?? NSNull(),
            ]))
        case .readProjectChangeBodies:
          if let refusal {
            connection.deliver(F.error(id: id, code: refusal, message: "No."))
            return
          }
          var oldSide = sides.old
          oldSide["file"] = old
          var newSide = sides.new
          newSide["file"] = new
          let frame = F.frame([
            "type": "project_change_bodies", "id": id, "project": "p", "worktree": NSNull(), "group": "staged",
            "old": oldSide, "new": newSide,
          ])
          if let hold {
            hold.keep { connection.deliver(frame) }
          } else {
            connection.deliver(frame)
          }
        default:
          break
        }
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    await eventually { client.state == .connected }
    return client
  }

  private func viewer(
    _ client: DeviceClient, group: String = "staged", sides: (old: F.Fields, new: F.Fields) = (side, side)
  ) throws -> ChangeViewerModel {
    ChangeViewerModel(
      client: client, project: "p", item: X.item(try X.change(group, old: sides.old, new: sides.new)),
      origin: .worktree(nil))
  }

  @Test func anUnchangedBinaryFileIsShownAsThatFile() async throws {
    let png = X.binaryFile(size: 4, mediaType: "image/png")
    let viewer = try viewer(await client(old: png, new: png))
    await viewer.load()
    guard case .loaded(let change) = viewer.state else {
      Issue.record("loaded")
      return
    }
    #expect(change.presentation == .identical)
    if case .shown(.image)? = viewer.whole {} else { Issue.record("the image is shown") }
  }

  @Test func anUnchangedTextFileIsShownAsItsText() async throws {
    let viewer = try viewer(await client())
    await viewer.load()
    #expect(viewer.whole == .shown(.text("same", size: 4)))
    #expect(viewer.wholeBody == .text("same", size: 4))
  }

  @Test func theBodyShownWholeIsAnUntrackedFileOrAnUnchangedOneOnceReadAndNoOther() async throws {
    var new = X.present("n.md", source: X.live("v1"))
    new["file"] = X.textFile("# Title\n")
    let untrackedSides = (old: X.absent, new: new)
    let untracked = try viewer(
      await client(patch: nil, group: "untracked", sides: untrackedSides), group: "untracked", sides: untrackedSides)
    await untracked.load()
    #expect(untracked.wholeBody == .text("# Title\n", size: 8))

    let differing = try viewer(await client(old: X.textFile("one"), new: X.textFile("two")))
    await differing.load()
    #expect(differing.wholeBody == nil)

    let held = HeldReply()
    let loading = try viewer(await client(hold: held))
    let read = Task { await loading.load() }
    await eventually { held.isHolding }
    #expect(loading.wholeBody == nil)
    held.release()
    await read.value

    let diff = try viewer(
      await client(patch: "diff --git a/a.png b/a.png\n--- a/a.png\n+++ b/a.png\n@@ -1 +1 @@\n-one\n+two\n"))
    await diff.load()
    #expect(diff.wholeBody == nil)
  }

  @Test func sidesThatTurnOutToDifferAreNotShown() async throws {
    let viewer = try viewer(await client(old: X.textFile("one"), new: X.textFile("two")))
    await viewer.load()
    #expect(viewer.whole == .unavailable)
  }

  @Test func aRefusedReadSaysWhyAndAChangeThatMovedOnSaysSo() async throws {
    let unsupported = try viewer(await client(refusal: "unsupported_file_type"))
    await unsupported.load()
    #expect(unsupported.whole == .unavailable)
    let changed = try viewer(await client(refusal: "source_changed"))
    await changed.load()
    #expect(changed.whole == .changed)
    let failed = try viewer(await client(refusal: "permission_denied"))
    await failed.load()
    if case .failed? = failed.whole {} else { Issue.record("a failed read is told") }
  }

  @Test func aRenameWithNothingElseChangedShowsTheFileItself() async throws {
    let sides = (old: X.present("a.txt", source: X.live("v1")), new: X.present("b.txt", source: X.live("v1")))
    let viewer = try viewer(
      await client(
        patch: "diff --git a/a.txt b/b.txt\nsimilarity index 100%\nrename from a.txt\nrename to b.txt\n",
        sides: sides),
      sides: sides)
    await viewer.load()
    guard case .loaded(let change) = viewer.state else {
      Issue.record("loaded")
      return
    }
    #expect(change.presentation == .renamedUnchanged)
    #expect(viewer.whole == .shown(.text("same", size: 4)))
  }

  @Test func aChangeWithLinesDoesNotReadItsFileWhole() async throws {
    let viewer = try viewer(
      await client(patch: "diff --git a/a.png b/a.png\n--- a/a.png\n+++ b/a.png\n@@ -1 +1 @@\n-one\n+two\n"))
    await viewer.load()
    guard case .loaded(let change) = viewer.state else {
      Issue.record("loaded")
      return
    }
    #expect(!change.presentation.showsWholeFile)
    #expect(viewer.whole == nil)
  }

  @Test func theFileIsLoadingWhileItsReadIsInFlight() async throws {
    let held = HeldReply()
    let viewer = try viewer(await client(hold: held))
    let loading = Task { await viewer.load() }
    await eventually { held.isHolding }
    #expect(viewer.whole == .loading)
    held.release()
    await loading.value
    #expect(viewer.whole == .shown(.text("same", size: 4)))
  }
}
