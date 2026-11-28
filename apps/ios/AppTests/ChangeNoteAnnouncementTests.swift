import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

private typealias F = ProtocolFixtures

/// How the daemon answers the read of a change's file.
private enum Answer: Sendable, CaseIterable {
  case delivered, tooLarge, movedOn, refused

  var refusal: (code: String, params: [String: String])? {
    switch self {
    case .delivered: nil
    case .tooLarge: ("limit_exceeded", ["limit": "file_bytes"])
    case .movedOn: ("source_changed", [:])
    case .refused: ("permission_denied", [:])
    }
  }

  func note(renamed: Bool) -> String {
    switch self {
    case .delivered:
      renamed
        ? "Renamed without changes to its content." : "No differences: both sides now hold the same content."
    case .tooLarge: "The full file is unavailable here, so its content is not shown."
    case .movedOn: "This change has moved on since it was read, so its content cannot be shown."
    case .refused: "Could not show this file's content. The app is not allowed to read this file."
    }
  }
}

/// The reply to the read of the file, kept back until the test lets it go.
private final class HeldReply: @unchecked Sendable {
  private let lock = NSLock()
  private var held: (@Sendable () -> Void)?

  var isHolding: Bool { lock.withLock { held != nil } }
  func keep(_ send: @escaping @Sendable () -> Void) { lock.withLock { held = send } }
  func release() { lock.withLock { held }?() }
}

@MainActor private final class Announcements {
  var posted: [String] = []
}

/// The note over a change with no lines to draw is announced once the read of its file settles ("A change with no lines
/// to draw shows the file itself" in `docs/product/project-pane-git-change-viewer.md`). What the view asks to have
/// spoken is read here, not VoiceOver speaking it.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ChangeNoteAnnouncementTests {
  /// For a rename without edits, and for a change whose two sides came to hold the same content.
  @Test(arguments: Answer.allCases, [true, false])
  private func theNoteIsAnnouncedOnceTheReadSettles(_ answer: Answer, renamed: Bool) async throws {
    let reply = HeldReply()
    let old = Self.side(renamed ? "a.txt" : "b.txt")
    let new = Self.side("b.txt")
    let client = await client(answer, reply, old: old, new: new, renamed: renamed)
    let entry: ControlOutput.ChangeEntry = try JSONDecoder().decode(
      ControlOutput.ChangeEntry.self,
      from: Data(F.frame(["group": "staged", "old": old, "new": new]).utf8))
    let viewer = ChangeViewerModel(
      client: client, project: "p", item: ChangeItems.item(entry), origin: .worktree(nil))
    let git = GitModel(client: client, project: "p", source: ProjectSourceModel(client: client, project: "p"))
    let announcements = Announcements()

    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    defer { window.isHidden = true }
    let host = UIHostingController(
      rootView: ChangeBody(client: client, git: git, viewer: viewer, wrap: true, imageFailed: false, open: { _ in })
        .environment(\.localizer, Localizer(language: "en"))
        .environment(\.announce) { announcements.posted.append($0) })
    window.rootViewController = host
    window.isHidden = false
    _ = await drawn(host.view)

    let read = Task { await viewer.load() }
    try await eventually { reply.isHolding }
    #expect(viewer.whole == .loading)
    _ = await drawn(host.view)
    #expect(announcements.posted.isEmpty, "Nothing is announced while the read is out")

    reply.release()
    await read.value
    try await eventually { !announcements.posted.isEmpty }
    let isolates: Set<Character> = ["\u{2068}", "\u{2069}"]
    #expect(
      announcements.posted.map { String($0.filter { !isolates.contains($0) }) } == [answer.note(renamed: renamed)])
  }

  private static func side(_ path: String) -> F.Fields {
    [
      "state": "present", "path": path, "kind": "file",
      "source": ["kind": "live", "root_id": "root", "version": "v1"] as F.Fields,
    ]
  }

  private static func text(_ text: String) -> F.Fields {
    ["size": text.utf8.count, "kind": "text", "media_type": NSNull(), "text": text]
  }

  /// A client of a daemon that reads the change as a rename without edits or with an empty patch, and answers the read
  /// of its file by `answer` once `reply` is released.
  private func client(
    _ answer: Answer, _ reply: HeldReply, old: F.Fields, new: F.Fields, renamed: Bool
  ) async -> DeviceClient {
    let header = "diff --git a/a.txt b/b.txt\nsimilarity index 100%\nrename from a.txt\nrename to b.txt\n"
    let patch = Self.text(renamed ? header : "")
    let whole = Self.text("same")
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot())
      connection.setOnBrowse { request, connection in
        guard let id = request.id else { return }
        let change: F.Fields = ["id": id, "project": "p", "worktree": NSNull(), "group": "staged"]
        switch request.body {
        case .readProjectChange:
          connection.deliver(
            F.frame(
              F.merged(change, ["type": "project_change", "head": "h", "old": old, "new": new, "patch": patch])))
        case .readProjectChangeBodies:
          let frame =
            if let refusal = answer.refusal {
              F.error(id: id, code: refusal.code, message: "No.", params: refusal.params)
            } else {
              F.frame(
                F.merged(
                  change,
                  [
                    "type": "project_change_bodies", "old": F.merged(old, ["file": whole]),
                    "new": F.merged(new, ["file": whole]),
                  ]))
            }
          reply.keep { connection.deliver(frame) }
        default:
          break
        }
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    try? await eventually { client.state == .connected }
    return client
  }

  /// Lets the app run until `condition` holds; one that never does is ended by the suite's time limit.
  private func eventually(_ condition: () -> Bool) async throws {
    while !condition() {
      try Task.checkCancellation()
      await Task.yield()
    }
  }
}
