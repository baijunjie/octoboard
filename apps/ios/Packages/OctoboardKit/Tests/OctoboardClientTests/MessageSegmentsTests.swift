import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func text(_ value: String) -> ControlInput.MessageSegment { .text(.init(text: value)) }
private func image(_ path: String) -> ControlInput.MessageSegment { .image(.init(path: path)) }
private func file(_ path: String) -> ControlInput.MessageSegment { .file(.init(path: path)) }

/// A queued message holding `segments`, as the daemon sends it.
private func queued(_ segments: [F.Fields], _ fields: F.Fields = [:]) throws -> ControlOutput.QueuedMessage {
  try decoded(F.queuedMessage(id: "q", text: "", F.merged(["segments": segments], fields)))
}

@MainActor
@Suite struct MessageSegmentsTests {
  // MARK: - What a queued message gives the composer

  @Test func aMessageReadsBackAsItsTextWithEachMentionImageAndFileAChipWhereItStood() throws {
    let message = try queued([
      F.textSegment("Look at "), F.mentionSegment("file", label: "my main.rs", content: "'src/my main.rs'"),
      F.textSegment(" and "), F.imageSegment("/c/a.png"), F.textSegment(" then "), F.fileSegment("/c/n b.txt"),
      F.mentionSegment("session", label: "Review", content: "s-9"),
    ])
    #expect(SessionComposer.isEditable(message))
    let held = try #require(MessageSegments.editable(message))
    #expect(held.attachments.map(\.name) == ["a.png", "n b.txt"])
    #expect(held.attachments.map(\.route) == [.messageImage, .file])
    #expect(held.attachments.map(\.path) == ["/c/a.png", "/c/n b.txt"])
    #expect(
      ComposerDraft.pieces(of: held.draft) == [
        .text("Look at "), .token(.mention(.init(kind: .file, label: "my main.rs", content: "'src/my main.rs'"))),
        .text(" and "), .token(.attachment(held.attachments[0].id)), .text(" then "),
        .token(.attachment(held.attachments[1].id)),
        .token(.mention(.init(kind: .session, label: "Review", content: "s-9"))),
      ])
    // Written back, it is the message it was.
    #expect(
      ComposerDraft.segments(of: held.draft, attachments: held.attachments) == [
        text("Look at "), .mention(.init(mention: .file, label: "my main.rs", content: "'src/my main.rs'")),
        text(" and "), image("/c/a.png"), text(" then "), file("/c/n b.txt"),
        .mention(.init(mention: .session, label: "Review", content: "s-9")),
      ])
  }

  @Test func aDirectoryMentionAndAnImageBetweenTextsAreEditableAndComeBackAsTheyStood() throws {
    let message = try queued([
      F.imageSegment("/c/a.png"), F.textSegment("in "),
      F.mentionSegment("directory", label: "docs", content: "docs"), F.textSegment(" now"),
    ])
    #expect(SessionComposer.isEditable(message))
    let held = try #require(MessageSegments.editable(message))
    #expect(
      ComposerDraft.pieces(of: held.draft) == [
        .token(.attachment(held.attachments[0].id)), .text("in "),
        .token(.mention(.init(kind: .directory, label: "docs", content: "docs"))), .text(" now"),
      ])
  }

  @Test func aMessageOfNothingButTextReadsBackAsThatText() throws {
    let held = try #require(MessageSegments.editable(try queued([F.textSegment("  keep\n  indent ")])))
    #expect(held.draft == "  keep\n  indent ")
    #expect(held.attachments.isEmpty)
  }

  @Test func aFileOnAWindowsHostIsNamedByTheLastPartOfItsPath() throws {
    let held = try #require(MessageSegments.editable(try queued([F.fileSegment(#"C:\c\notes.txt"#)]), windows: true))
    #expect(held.attachments.map(\.name) == ["notes.txt"])
  }

  @Test func aMessageWithASegmentOrMentionKindThisBuildDoesNotKnowIsNotEdited() throws {
    let unknownSegment = try queued([F.textSegment("Hi"), ["kind": "audio", "path": "/c/a.wav"]])
    #expect(MessageSegments.editable(unknownSegment) == nil)
    #expect(!SessionComposer.isEditable(unknownSegment))

    let unknownMention = try queued([
      F.textSegment("See "), F.mentionSegment("symbol", label: "run", content: "run"),
    ])
    #expect(MessageSegments.editable(unknownMention) == nil)
    #expect(!SessionComposer.isEditable(unknownMention))
  }

  @Test func textHoldingAChipsOwnCharactersReadsBackAsPlainText() throws {
    let held = try #require(MessageSegments.editable(try queued([F.textSegment("a\u{FFF9}b\u{FFFB}c\u{FFFC}")])))
    #expect(held.draft == "abc")
  }

  // MARK: - How a queued message is listed

  @Test func onlyTheQueuePreviewCollapsesBlankLines() throws {
    let original = "## dasdasd\n\nDa\n\n\n\n\nDads"
    let message = try queued([F.textSegment(original)])
    #expect(MessageSegments.line(message) == [.text("## dasdasd Da Dads")])
    #expect(MessageSegments.shown(message) == [.text(original)])
    let held = try #require(MessageSegments.editable(message))
    #expect(ComposerDraft.segments(of: held.draft, attachments: held.attachments) == [text(original)])
  }

  @Test func aRowListsItsPiecesAsOneLineEachRunOfWhitespaceOneSpace() throws {
    let message = try queued([
      F.textSegment("  Compare\n"), F.mentionSegment("file", label: "a.rs", content: "src/a.rs"),
      F.textSegment(" with   "), F.mentionSegment("directory", label: "docs", content: "docs"),
      F.imageSegment("/c/p.png"), F.fileSegment("/c/n.txt"), F.textSegment(" now \n"),
    ])
    #expect(
      MessageSegments.line(message) == [
        .text("Compare "), .mention(.file, label: "a.rs"), .text(" with "), .mention(.directory, label: "docs"),
        .image(name: "p.png"), .file(name: "n.txt"), .text(" now"),
      ])
    #expect(MessageSegments.attachmentCount(of: message) == 2)
  }

  @Test func aSegmentOrMentionKindThisBuildDoesNotKnowIsLeftOutOfTheRow() throws {
    let message = try queued([
      F.textSegment("Before "), ["kind": "audio", "path": "/c/a.wav"],
      F.mentionSegment("symbol", label: "run", content: "run"), F.textSegment("after"),
    ])
    #expect(MessageSegments.line(message) == [.text("Before after")])
    #expect(MessageSegments.attachmentCount(of: message) == 0)
  }

  @Test func aMessageOfAnImageAloneListsItsChipAndCountsTheImage() throws {
    let message = try queued([F.imageSegment("/c/p.png")])
    #expect(MessageSegments.line(message) == [.image(name: "p.png")])
    #expect(MessageSegments.attachmentCount(of: message) == 1)
  }

  @Test func aRowShowsEachPieceInItsPlaceTheImagesAndFilesByName() throws {
    let message = try queued([
      F.textSegment("Compare "), F.mentionSegment("file", label: "a.rs", content: "src/a.rs"),
      F.imageSegment("/c/p.png"), ["kind": "audio", "path": "/c/a.wav"], F.fileSegment("/c/n.txt"),
      F.mentionSegment("symbol", label: "run", content: "run"),
    ])
    #expect(
      MessageSegments.shown(message) == [
        .text("Compare "), .mention(.file, label: "a.rs"), .image(name: "p.png"), .file(name: "n.txt"),
      ])
  }

  // MARK: - Editing

  @Test func anUneditableMessageIsNotEdited() async throws {
    let composer = SessionComposer(session: "s1")
    var sent: [ControlInput.RequestBody] = []
    let request: SessionComposer.Request = { body throws(RequestError) in
      sent.append(body)
      return .ack(.init(id: "r"))
    }
    let unknown = try queued([F.textSegment("Hi"), ["kind": "audio", "path": "/c/a.wav"]])
    await composer.edit(unknown, windows: false, request: request) { _ in Issue.record("no failure") }
    #expect(composer.editing == nil)
    #expect(sent.isEmpty)
  }

  @Test func anEditOvertakenByContentTheComposerCannotHoldIsKeptAsANewMessageItsModeLeftAloneAndTheUserToldOnce()
    async throws
  {
    let composer = SessionComposer(session: "s1")
    var sent: [ControlInput.RequestBody] = []
    let request: SessionComposer.Request = { body throws(RequestError) in
      sent.append(body)
      return .ack(.init(id: "r"))
    }
    composer.draft = "half"
    await composer.edit(
      try queued([F.textSegment("Run it")], ["mode": "when_idle"]), windows: false, request: request
    ) { _ in }
    // Held back as manual while it is edited.
    #expect(sent.count == 1)
    composer.draft = "Run it, edited"
    let overtaken = try queued(
      [F.textSegment("Run it"), ["kind": "audio", "path": "/c/a.wav"]], ["mode": "manual"])
    composer.queueChanged([overtaken])
    #expect(composer.editing == nil)
    #expect(composer.draft == "half\nRun it, edited")
    #expect(composer.editKeptUntold)
    // Back in When idle, the message could go with content nobody here has seen: a Cancel or Save tapped as the edit
    // ended sends nothing either.
    await composer.endEdit(request: request) { _ in Issue.record("no failure") }
    await composer.saveEdit(capabilities: .none, request: request) { _ in Issue.record("no failure") }
    #expect(sent.count == 1)
    composer.editKeptTold()
    #expect(!composer.editKeptUntold)
  }

  @Test func anEditWhoseMessageLeftTheQueueEndsWithNothingToPutBackOrTell() async throws {
    let composer = SessionComposer(session: "s1")
    let request: SessionComposer.Request = { _ throws(RequestError) in .ack(.init(id: "r")) }
    composer.draft = "half"
    await composer.edit(
      try queued([F.textSegment("Run it")], ["mode": "when_idle"]), windows: false, request: request
    ) { _ in }
    composer.draft = "Run it, edited"
    composer.queueChanged([])
    #expect(composer.editing == nil)
    #expect(composer.draft == "half\nRun it, edited")
    #expect(!composer.editKeptUntold)
  }

  @Test func anEditIsNotEndedWhileItsSaveIsOutButIsOnceTheSaveIsRefused() async throws {
    let composer = SessionComposer(session: "s1")
    let capabilities = ComposerCapabilities(takesImages: true, takesCommands: false, attachmentLimits: nil)
    let refusal = DaemonError(code: "queued_message_not_found", params: [:], message: "gone")
    let overtaken = try queued([F.textSegment("Run it"), ["kind": "audio", "path": "/c/a.wav"]])
    var sent: [ControlInput.RequestBody] = []
    var told: [DaemonError] = []
    var endedDuringSave: Bool?
    let request: SessionComposer.Request = { body throws(RequestError) in
      sent.append(body)
      guard case .updateQueuedMessage = body else { return .ack(.init(id: "r")) }
      composer.queueChanged([overtaken])
      endedDuringSave = composer.editing == nil
      throw .daemon(refusal)
    }
    composer.draft = "half"
    await composer.edit(
      try queued([F.textSegment("Run it")], ["mode": "when_idle"]), windows: false, request: request
    ) { _ in }
    composer.draft = "Run it, edited"
    await composer.saveEdit(capabilities: capabilities, request: request) { told.append($0) }
    #expect(endedDuringSave == false)
    #expect(told == [refusal])
    #expect(composer.editing == nil)
    #expect(composer.draft == "half\nRun it, edited")
    #expect(composer.editKeptUntold)
    #expect(sent.map(\.tag) == ["set_queued_message_mode", "update_queued_message"])
  }

  @Test(arguments: [false, true]) func aSavedMessageThenChangedToContentTheComposerCannotHoldKeepsItsMode(
    confirms: Bool
  ) async throws {
    let composer = SessionComposer(session: "s1")
    let overtaken = try queued([F.textSegment("Edited"), ["kind": "audio", "path": "/c/a.wav"]])
    var sent: [ControlInput.RequestBody] = []
    let request: SessionComposer.Request = { body throws(RequestError) in
      sent.append(body)
      guard case .updateQueuedMessage = body else { return .ack(.init(id: "r")) }
      composer.queueChanged([overtaken])
      // A daemon that predates `base` (0.2.6) answers `ack`.
      guard confirms else { return .ack(.init(id: "r")) }
      return .queuedMessageUpdated(
        .init(id: "r", content: .init(segments: [.text(.init(text: "Edited"))], command: false)))
    }
    await composer.edit(
      try queued([F.textSegment("Run it")], ["mode": "when_idle"]), windows: false, request: request
    ) { _ in }
    composer.draft = "Edited"
    await composer.saveEdit(capabilities: .none, request: request) { _ in Issue.record("no failure") }
    #expect(composer.editing == nil)
    #expect(sent.map(\.tag) == ["set_queued_message_mode", "update_queued_message"])
  }

  @Test func anEditOvertakenWhileANewMessageWasGoingOutEndsOnceItIsSentItsModeLeftAlone() async throws {
    let composer = SessionComposer(session: "s1")
    let queueing = ComposerCapabilities(
      takesImages: true, takesCommands: false, attachmentLimits: nil, queueOffered: true)
    let overtaken = try queued([F.textSegment("Run it"), ["kind": "audio", "path": "/c/a.wav"]])
    var sent: [ControlInput.RequestBody] = []
    var skipped: Bool?
    let request: SessionComposer.Request = { body throws(RequestError) in
      sent.append(body)
      guard case .createQueuedMessage = body else { return .ack(.init(id: "r")) }
      // The edit begins and its message is overtaken while the new message is out.
      await composer.edit(
        try! queued([F.textSegment("Run it")], ["mode": "when_idle"]), windows: false,
        request: { _ throws(RequestError) in .ack(.init(id: "r")) }
      ) { _ in }
      composer.queueChanged([overtaken])
      skipped = composer.editing != nil
      return .ack(.init(id: "r"))
    }
    composer.draft = "new"
    await composer.send(capabilities: queueing, mode: .manual, request: request)
    #expect(skipped == true)
    #expect(composer.editing == nil)
    #expect(composer.editKeptUntold)
    #expect(sent.map(\.tag) == ["create_queued_message"])
  }

  @Test(arguments: ["field_required", "unreadable_request"]) func aRefusalNamingSegmentsKeepsWhatWasHeld(
    code: String
  ) async throws {
    let refusal = DaemonError(code: code, params: ["field": "segments"], message: "refused")
    let capabilities = ComposerCapabilities(takesImages: true, takesCommands: false, attachmentLimits: nil)
    let queueing = ComposerCapabilities(
      takesImages: true, takesCommands: false, attachmentLimits: nil, queueOffered: true)
    let refuse: SessionComposer.Request = { _ throws(RequestError) in throw .daemon(refusal) }

    let direct = SessionComposer(session: "s1")
    direct.draft = "Hello"
    await direct.send(capabilities: capabilities, request: refuse)
    #expect(direct.refusal == refusal)
    #expect(direct.draft == "Hello")

    let queue = SessionComposer(session: "s1")
    queue.draft = "Hello"
    await queue.send(capabilities: queueing, mode: .manual, request: refuse)
    #expect(queue.refusal == refusal)
    #expect(queue.draft == "Hello")

    let editing = SessionComposer(session: "s1")
    var told: [DaemonError] = []
    let accept: SessionComposer.Request = { _ throws(RequestError) in .ack(.init(id: "r")) }
    await editing.edit(try queued([F.textSegment("Hello")]), windows: false, request: accept) { _ in }
    editing.draft = "Hello again"
    await editing.saveEdit(capabilities: queueing, request: refuse) { told.append($0) }
    #expect(told == [refusal])
    #expect(editing.editing?.message == "q")
    #expect(editing.draft == "Hello again")
  }
}
