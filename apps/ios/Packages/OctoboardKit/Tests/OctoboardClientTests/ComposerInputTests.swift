import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// A device whose store holds the sessions of `sessions` (id, project, status), the daemon keeping a composer queue
/// unless `queue` is false.
@MainActor
private func device(_ sessions: [(String, String?, String)], queue: Bool = true) throws -> DeviceTerminals {
  let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d") { _ in }, errors: ErrorCenter())
  let snapshot = F.snapshot(
    sessions: sessions.map { F.session(id: $0.0, workspace: "c1", project: $0.1, title: $0.0, status: $0.2) },
    messageQueues: queue ? [] : nil)
  client.store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
  return DeviceTerminals(client: client)
}

/// What writes into a session's composer from elsewhere: the file viewer's Quote and the Files rows' Add as context
/// ("Text from elsewhere" in `docs/product/message-composer.md`).
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ComposerInputTests {
  @Test func aPathIsAddedOnALineOfItsOwnQuotedAsAFileMentionIsAndWithoutSendingAnything() {
    let composer = SessionComposer(session: "s1")
    composer.addContext("src/a.rs")
    // A draft of blanks alone is replaced.
    #expect(composer.draft == "src/a.rs")
    composer.addContext("docs/my notes.md")
    #expect(composer.draft == "src/a.rs\n'docs/my notes.md'")
    composer.draft = "look at\n"
    composer.addContext("src")
    #expect(composer.draft == "look at\nsrc")
    #expect(!composer.sending)
    composer.addContext("")
    #expect(composer.draft == "look at\nsrc")
  }

  @Test func textFromElsewhereHoldsNoChipOfItsOwn() {
    let composer = SessionComposer(session: "s1")
    composer.quote("a\u{FFFC}b\u{FFF9}c")
    #expect(composer.draft == "> abc\n")
    composer.draft = ""
    composer.addContext("x\u{FFFC}y")
    #expect(composer.draft == "xy")
  }

  @Test func textFromElsewhereGoesAfterAChipAlreadyInTheDraft() {
    let composer = SessionComposer(session: "s1")
    let chip = ComposerDraft.marker(.mention(.init(kind: .file, label: "a.rs", content: "a.rs")))
    composer.draft = "see " + chip
    composer.quote("line")
    #expect(composer.draft == "see " + chip + "\n> line\n")
  }

  @Test func theComposerOfTheSessionShownTakesItWhereItShowsOneAndBelongsToTheProject() throws {
    let terminals = try device([
      ("work", "p1", "working"), ("idle", "p1", "idle"), ("other", "p2", "idle"), ("workspace", nil, "idle"),
      ("archived", "p1", "archived"), ("away", "p1", "interrupted"),
    ])
    #expect(terminals.inputComposer("idle", project: "p1") === terminals.composer("idle"))
    #expect(terminals.inputComposer("work", project: "p1") === terminals.composer("work"))
    // Without a project (the viewer of a file outside one), the session's own composer.
    #expect(terminals.inputComposer("other") === terminals.composer("other"))
    // Another project's session, a hub session, none selected and one the store does not hold take nothing.
    #expect(terminals.inputComposer("other", project: "p1") == nil)
    #expect(terminals.inputComposer("workspace", project: "p1") == nil)
    #expect(terminals.inputComposer(nil, project: "p1") == nil)
    #expect(terminals.inputComposer("unknown", project: "p1") == nil)
    // No composer shows for an archived session; an interrupted one has it where the daemon keeps the queue.
    #expect(terminals.inputComposer("archived", project: "p1") == nil)
    #expect(terminals.inputComposer("away", project: "p1") === terminals.composer("away"))
  }

  @Test func anInterruptedSessionOfADaemonWithoutTheQueueTakesNothing() throws {
    let terminals = try device([("away", "p1", "interrupted"), ("idle", "p1", "idle")], queue: false)
    #expect(terminals.inputComposer("away", project: "p1") == nil)
    #expect(terminals.inputComposer("idle", project: "p1") === terminals.composer("idle"))
  }
}
