import Foundation
import OctoboardProtocol
import OctoboardTestSupport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// Answers the queue's requests as a daemon would, recording them; a request whose `type` is in `refusals` is refused
/// with that error, and one in `held` waits until the test lets it go.
@MainActor
private final class QueueDaemon {
  var requests: [ControlInput.RequestBody] = []
  var refusals: [String: DaemonError] = [:]
  var dropped: Set<String> = []
  var held: Set<String> = []
  /// What a save is answered to have stored; nil answers `ack`, as a daemon that predates `base` (0.2.6) does.
  var stored: ControlOutput.QueuedMessageBase?
  var waiting: [String: CheckedContinuation<Void, Never>] = [:]

  func handle(_ body: ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event {
    requests.append(body)
    if held.contains(body.tag) {
      await withCheckedContinuation { waiting[body.tag] = $0 }
    }
    if let refusal = refusals[body.tag] { throw .daemon(refusal) }
    if dropped.contains(body.tag) { throw .connectionLost }
    if case .createQueuedMessage = body { return .queuedMessageCreated(.init(id: "r", message: "q-new")) }
    if case .updateQueuedMessage = body, let stored {
      return .queuedMessageUpdated(.init(id: "r", content: stored))
    }
    return .ack(.init(id: "r"))
  }

  func release(_ tag: String) {
    waiting.removeValue(forKey: tag)?.resume()
  }

  var request: SessionComposer.Request {
    { body throws(RequestError) in try await self.handle(body) }
  }

  var created: [ControlInput.RequestBody.CreateQueuedMessage] {
    requests.compactMap { if case .createQueuedMessage(let create) = $0 { create } else { nil } }
  }

  var updates: [ControlInput.RequestBody.UpdateQueuedMessage] {
    requests.compactMap { if case .updateQueuedMessage(let update) = $0 { update } else { nil } }
  }

  var modes: [ControlInput.RequestBody.SetQueuedMessageMode] {
    requests.compactMap { if case .setQueuedMessageMode(let mode) = $0 { mode } else { nil } }
  }
}

private let queueing = ComposerCapabilities(
  takesImages: true, takesCommands: true, attachmentLimits: nil, queueOffered: true)

private func message(
  _ id: String, _ text: String = "Check the logs", mode: String = "when_idle", images: [String] = [],
  files: [String] = []
) throws -> ControlOutput.QueuedMessage {
  let segments = images.map(F.imageSegment) + (text.isEmpty ? [] : [F.textSegment(text)]) + files.map(F.fileSegment)
  let fields = F.queuedMessage(id: id, text: "", ["mode": mode, "segments": segments])
  return try JSONDecoder().decode(ControlOutput.QueuedMessage.self, from: Data(F.frame(fields).utf8))
}

private func event(_ frame: String) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
}

/// An attachment already saved on the daemon's host.
private func ready(_ path: String, _ route: AttachmentRoute = .file) -> ComposerAttachment {
  ComposerAttachment(id: UUID(), name: path, route: route, state: .ready(path: path))
}

/// The chip of `attachment` as the draft holds it.
private func chip(_ attachment: ComposerAttachment) -> String {
  ComposerDraft.marker(.attachment(attachment.id))
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ComposerQueueTests {
  // MARK: - The store

  @Test func theStoreKeepsEachSessionsQueueFromTheSnapshotAndItsChanges() throws {
    let store = DeviceStore()
    store.apply(
      try event(
        F.snapshot(
          sessions: [F.session(id: "s1", workspace: "c1", title: "A")],
          messageQueues: [
            F.messageQueue(session: "s1", messages: [F.queuedMessage(id: "q1", text: "one")]),
            F.messageQueue(session: "s2", messages: []),
          ])))
    #expect(store.queueOffered)
    #expect(store.queue("s1").map(\.id) == ["q1"])
    #expect(store.messageQueues?["s2"] == nil)

    store.apply(
      try event(
        F.sessionMessageQueue(
          session: "s1", messages: [F.queuedMessage(id: "q2", text: "two"), F.queuedMessage(id: "q1", text: "one")])))
    #expect(store.queue("s1").map(\.id) == ["q2", "q1"])

    store.apply(try event(F.sessionMessageQueue(session: "s1", messages: [])))
    #expect(store.queue("s1").isEmpty)
    #expect(store.messageQueues?["s1"] == nil)
    #expect(store.queueOffered)
  }

  @Test func aDaemonThatPredatesTheQueueOffersNone() throws {
    let store = DeviceStore()
    store.apply(try event(F.snapshot()))
    #expect(!store.queueOffered)
    #expect(ComposerCapabilities.of(try sessionRecord(), in: store).queueOffered == false)
  }

  @Test func aSnapshotWithAnEmptyQueueListStillOffersTheQueue() throws {
    let store = DeviceStore()
    store.apply(try event(F.snapshot(messageQueues: [])))
    #expect(store.queueOffered)
    #expect(store.queue("s1").isEmpty)
  }

  @Test func aLaterSnapshotReplacesTheQueuesAndOneWithoutThemOffersNone() throws {
    let store = DeviceStore()
    func snapshot(_ session: String, _ id: String) throws -> ControlOutput.Event {
      try event(
        F.snapshot(
          messageQueues: [F.messageQueue(session: session, messages: [F.queuedMessage(id: id, text: "x")])]))
    }
    store.apply(try snapshot("s1", "q1"))
    store.apply(try snapshot("s2", "q2"))
    #expect(store.queue("s1").isEmpty)
    #expect(store.queue("s2").map(\.id) == ["q2"])
    store.apply(try event(F.snapshot()))
    #expect(!store.queueOffered)
    #expect(store.queue("s2").isEmpty)
  }

  @Test func deletingASessionKeepsTheOtherSessionsQueues() throws {
    let store = DeviceStore()
    store.apply(
      try event(
        F.snapshot(
          messageQueues: [
            F.messageQueue(session: "s1", messages: [F.queuedMessage(id: "q1", text: "x")]),
            F.messageQueue(session: "s2", messages: [F.queuedMessage(id: "q2", text: "y")]),
          ])))
    store.apply(try event(F.sessionDeleted("s1")))
    #expect(store.queue("s1").isEmpty)
    #expect(store.queue("s2").map(\.id) == ["q2"])
    #expect(store.queueOffered)
  }

  private func sessionRecord(_ fields: F.Fields = [:]) throws -> ControlOutput.Session {
    try JSONDecoder().decode(
      ControlOutput.Session.self, from: Data(F.frame(F.session(id: "s1", workspace: "c1", title: "A", fields)).utf8))
  }

  @Test func theSendModeReadsAModeThisBuildDoesNotKnowAsNoneChosen() throws {
    #expect(SessionComposer.sendMode(of: try sessionRecord()) == .now)
    #expect(SessionComposer.sendMode(of: try sessionRecord(["send_mode": "manual"])) == .manual)
    #expect(SessionComposer.sendMode(of: try sessionRecord(["send_mode": "at_dawn"])) == nil)
    #expect(SessionComposer.mode(of: try message("q", mode: "when_idle")) == .whenIdle)
    #expect(SessionComposer.mode(of: try message("q", mode: "later")) == .manual)
  }

  @Test func theFixturesCarryTheSendModeAndTheQueuedMessageFieldsTheClientReads() throws {
    #expect(try sessionRecord().sendMode == .now)
    #expect(try sessionRecord(["send_mode": "when_idle"]).sendMode == .whenIdle)

    let failure: F.Fields = [
      "kind": "refused", "code": "message_refused", "params": ["agent": "Claude Code"], "message": "Refused.",
    ]
    let fields = F.queuedMessage(
      id: "q", text: "x", ["state": "sending", "command": true, "created_at": 42, "failure": failure])
    let queued = try JSONDecoder().decode(
      ControlOutput.QueuedMessage.self, from: Data(F.frame(fields).utf8))
    #expect(queued.state == .sending)
    #expect(queued.command)
    #expect(queued.createdAt == 42)
    #expect(queued.failure?.kind == .refused)
    #expect(queued.failure?.code == "message_refused")
    #expect(queued.failure?.params == ["agent": "Claude Code"])
    #expect(try message("q").failure == nil)
    #expect(try message("q").state == .waiting)
  }

  // MARK: - Sending into the queue

  @Test func aMessageGoesOntoTheQueueInTheModeChosenWithItsImagesAndFilesWhereTheyStand() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    let image = ready("/c/s1/a.png", .messageImage)
    let file = ready("/c/s1/notes.txt")
    composer.attachments = [image, file]
    composer.draft = "\n  \n  Look at " + chip(image) + " and " + chip(file) + "\n\n"
    await composer.send(capabilities: queueing, mode: .whenIdle, request: daemon.request)

    let create = daemon.created.first
    #expect(create?.session == "s1")
    // In their order. Leading blank lines and trailing whitespace go; indentation stays.
    #expect(
      create?.segments == [
        .text(.init(text: "  Look at ")), .image(.init(path: "/c/s1/a.png")), .text(.init(text: " and ")),
        .file(.init(path: "/c/s1/notes.txt")),
      ])
    #expect(create?.command == nil)
    #expect(create?.mode == .whenIdle)
    #expect(composer.draft.isEmpty)
    #expect(composer.attachments.isEmpty)
  }

  @Test func aModeThisBuildDoesNotKnowIsLeftToTheDaemon() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "hello"
    await composer.send(capabilities: queueing, mode: nil, request: daemon.request)
    #expect(daemon.created.first?.mode == nil)
  }

  @Test func eachSendModeGoesToTheDaemonAsChosen() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    for mode in [ControlInput.SendMode.now, .whenIdle, .manual] {
      composer.draft = "hello"
      await composer.send(capabilities: queueing, mode: mode, request: daemon.request)
    }
    #expect(daemon.created.map(\.mode) == [.now, .whenIdle, .manual])
  }

  @Test func aLoneSlashCommandGoesAsACommandOnlyWhereTheAgentTakesThem() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "  /compact keep it short \n"
    await composer.send(capabilities: queueing, mode: .now, request: daemon.request)
    #expect(daemon.created.last?.command == true)
    #expect(daemon.created.last?.segments == [.text(.init(text: "/compact keep it short"))])

    composer.draft = "/compact"
    var plain = queueing
    plain.takesCommands = false
    await composer.send(capabilities: plain, mode: .now, request: daemon.request)
    #expect(daemon.created.last?.command == nil)
    #expect(daemon.created.last?.segments == [.text(.init(text: "/compact"))])
  }

  @Test func aSlashCommandWithFilesOnSeveralLinesOrAPathGoesAsText() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    let notes = ready("/c/s1/notes.txt")
    composer.attachments = [notes]
    composer.draft = "/compact " + chip(notes)
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(daemon.created.last?.segments == [.text(.init(text: "/compact ")), .file(.init(path: "/c/s1/notes.txt"))])
    #expect(daemon.created.last?.command == nil)

    for text in ["/compact\nand then more", "/usr/bin is missing"] {
      composer.draft = text
      await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
      #expect(daemon.created.last?.segments == [.text(.init(text: text))])
      #expect(daemon.created.last?.command == nil)
    }
  }

  @Test func nothingIsQueuedForAnEmptyDraftOrWhileAFileIsStillOnItsWay() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = " \n  "
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(daemon.requests.isEmpty)

    let uploading = ComposerAttachment(
      id: UUID(), name: "a.txt", route: .file, state: .uploading(sent: 1, total: 2))
    composer.attachments = [uploading]
    composer.draft = "hello" + chip(uploading)
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(daemon.requests.isEmpty)
    // A file whose chip was deleted is not waited for.
    composer.draft = "hello"
    #expect(composer.canSend)

    // An image alone is a message.
    let image = ready("/c/s1/p.png", .messageImage)
    composer.attachments = [image]
    composer.draft = chip(image)
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(daemon.created.first?.segments == [.image(.init(path: "/c/s1/p.png"))])
  }

  @Test func aRefusedSendKeepsEverythingWithTheRefusal() async {
    let daemon = QueueDaemon()
    daemon.refusals["create_queued_message"] = DaemonError(code: "limit_exceeded", message: "Too many.")
    let composer = SessionComposer(session: "s1")
    composer.draft = "hello"
    composer.attachments = [ready("/c/s1/notes.txt")]
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(composer.draft == "hello")
    #expect(composer.attachments.count == 1)
    #expect(composer.refusal?.code == "limit_exceeded")
  }

  @Test func aDroppedConnectionKeepsTheMessageWithoutARefusalAndANewSendClearsTheLastRefusal() async {
    let daemon = QueueDaemon()
    daemon.dropped = ["create_queued_message"]
    let composer = SessionComposer(session: "s1")
    composer.draft = "hello"
    composer.attachments = [ready("/c/s1/notes.txt")]
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(composer.refusal == nil)
    #expect(composer.draft == "hello")
    #expect(composer.attachments.count == 1)
    #expect(!composer.sending)

    daemon.dropped = []
    daemon.refusals["create_queued_message"] = DaemonError(code: "limit_exceeded", message: "Too many.")
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(composer.refusal?.code == "limit_exceeded")
    daemon.refusals = [:]
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(composer.refusal == nil)
    #expect(composer.draft.isEmpty)
  }

  @Test func whatIsQuotedWhileTheMessageIsOutStaysAndWhatWentLeaves() async {
    let daemon = QueueDaemon()
    daemon.held = ["create_queued_message"]
    let composer = SessionComposer(session: "s1")
    composer.draft = "first"
    let send = Task {
      await composer.send(capabilities: queueing, mode: .now, request: daemon.request)
    }
    await eventually { daemon.waiting["create_queued_message"] != nil }
    composer.quote("a line")
    daemon.release("create_queued_message")
    await send.value
    #expect(composer.draft == "> a line\n")
  }

  @Test func filesAttachedWhileTheMessageIsOutStayAndTheOnesSentLeave() async {
    let daemon = QueueDaemon()
    daemon.held = ["create_queued_message"]
    let composer = SessionComposer(session: "s1")
    let sent = ready("/c/s1/a.txt")
    composer.attachments = [sent]
    composer.draft = "first " + chip(sent)
    let send = Task {
      await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    }
    await eventually { daemon.waiting["create_queued_message"] != nil }
    #expect(composer.sending)
    let late = ready("/c/s1/late.png", .messageImage)
    composer.attachments.append(late)
    daemon.release("create_queued_message")
    await send.value
    #expect(composer.attachments == [late])
    #expect(composer.draft.isEmpty)
    #expect(!composer.sending)
    #expect(daemon.created.first?.segments == [.text(.init(text: "first ")), .file(.init(path: "/c/s1/a.txt"))])
  }

  @Test func aDaemonWithoutTheQueueIgnoresTheModeAndSendsTheMessageItself() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "hello"
    await composer.send(capabilities: .none, mode: .whenIdle, request: daemon.request)
    #expect(daemon.requests == [.sendMessage(.init(session: "s1", segments: [.text(.init(text: "hello"))]))])
    #expect(composer.draft.isEmpty)
  }

  // MARK: - Editing a queued message

  @Test func editingSetsTheNewMessageAsideAndHoldsAWhenIdleMessageAsManual() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    let aside = ready("/run/s1/a.txt")
    composer.attachments = [aside]
    let queued = try message("q1", "Run the tests", images: ["/c/s1/p.png"], files: ["/c/s1/My notes.txt"])
    await composer.edit(queued, windows: false, request: daemon.request) { _ in Issue.record("no failure") }

    #expect(composer.editing?.message == "q1")
    #expect(composer.draft == chip(composer.attachments[0]) + "Run the tests" + chip(composer.attachments[1]))
    #expect(composer.attachments.map(\.path) == ["/c/s1/p.png", "/c/s1/My notes.txt"])
    #expect(composer.attachments.map(\.route) == [.messageImage, .file])
    #expect(composer.attachments.map(\.name) == ["p.png", "My notes.txt"])
    #expect(composer.editing?.setAside.draft == "half written")
    #expect(composer.editing?.setAside.attachments == [aside])
    #expect(composer.editing?.shownMode == .whenIdle)
    #expect(daemon.modes.map(\.mode) == [.manual])
    // Sending is not what the editor does now: only Save.
    await composer.send(capabilities: queueing, mode: .now, request: daemon.request)
    #expect(daemon.created.isEmpty)
  }

  @Test func startingAnEditAsksForFocusAndClearsTheLastRefusal() async throws {
    let daemon = QueueDaemon()
    daemon.refusals["create_queued_message"] = DaemonError(code: "limit_exceeded", message: "Too many.")
    let composer = SessionComposer(session: "s1")
    composer.draft = "hello"
    await composer.send(capabilities: queueing, mode: .manual, request: daemon.request)
    #expect(composer.refusal != nil)
    let before = composer.focusRequests
    await composer.edit(try message("q1", mode: "manual"), windows: false, request: daemon.request) { _ in }
    #expect(composer.focusRequests == before + 1)
    #expect(composer.refusal == nil)
  }

  @Test func cancellingBringsTheSetAsideMessageAndTheModeBack() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "changed but not saved"
    await composer.endEdit(request: daemon.request) { _ in }
    #expect(composer.editing == nil)
    #expect(composer.draft == "half written")
    #expect(daemon.modes.map(\.mode) == [.manual, .whenIdle])
    #expect(daemon.updates.isEmpty)
  }

  @Test func cancellingWithNoEditUnderWayChangesNothing() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "text"
    await composer.endEdit(request: daemon.request) { _ in }
    composer.queueChanged([])
    #expect(composer.draft == "text")
    #expect(daemon.requests.isEmpty)
  }

  @Test func aManualMessageIsNotReModed() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1", mode: "manual"), windows: false, request: daemon.request) { _ in }
    await composer.endEdit(request: daemon.request) { _ in }
    #expect(daemon.modes.isEmpty)
  }

  @Test func aModeThisBuildDoesNotKnowIsEditedAsManualAndNotHeldBack() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1", mode: "later"), windows: false, request: daemon.request) { _ in }
    await composer.endEdit(request: daemon.request) { _ in }
    #expect(daemon.modes.isEmpty)
  }

  @Test func aModeChosenDuringTheEditIsAppliedWhenItEnds() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    await composer.pickMode(.manual, of: "q1", request: daemon.request) { _ in }
    #expect(composer.editing?.shownMode == .manual)
    // Recorded, not sent: the message stays held as manual.
    #expect(daemon.modes.map(\.mode) == [.manual])
    await composer.endEdit(request: daemon.request) { _ in }
    #expect(daemon.modes.map(\.mode) == [.manual])
  }

  @Test func aModeChosenForAManualMessageDuringItsEditIsAppliedWhenTheEditEnds() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1", mode: "manual"), windows: false, request: daemon.request) { _ in }
    #expect(composer.editing?.shownMode == .manual)
    await composer.pickMode(.whenIdle, of: "q1", request: daemon.request) { _ in }
    #expect(composer.editing?.shownMode == .whenIdle)
    #expect(daemon.modes.isEmpty)
    await composer.endEdit(request: daemon.request) { _ in }
    #expect(daemon.modes.map { "\($0.message):\($0.mode.rawValue)" } == ["q1:when_idle"])
  }

  @Test func pickingTheModeOfAnotherMessageSetsItAtOnce() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.pickMode(.whenIdle, of: "q2", request: daemon.request) { _ in }
    #expect(daemon.modes.first?.message == "q2")
    #expect(daemon.modes.first?.mode == .whenIdle)
  }

  @Test func aMessageGoneBeforeItsModeIsPutBackIsNotTold() async throws {
    let daemon = QueueDaemon()
    daemon.refusals["set_queued_message_mode"] = DaemonError(code: "queued_message_not_found", message: "Gone.")
    let composer = SessionComposer(session: "s1")
    var told: [String] = []
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { told.append($0.code) }
    await composer.endEdit(request: daemon.request) { told.append($0.code) }
    #expect(told.isEmpty)
    await composer.pickMode(.manual, of: "q2", request: daemon.request) { told.append($0.code) }
    #expect(told == ["queued_message_not_found"])
  }

  @Test func aRefusalOfHoldingBackOrPuttingBackAModeIsToldUnlessTheMessageIsGone() async throws {
    let daemon = QueueDaemon()
    daemon.refusals["set_queued_message_mode"] = DaemonError(code: "queued_message_sending", message: "Sending.")
    let composer = SessionComposer(session: "s1")
    var told: [String] = []
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { told.append($0.code) }
    await composer.endEdit(request: daemon.request) { told.append($0.code) }
    #expect(told == ["queued_message_sending", "queued_message_sending"])
  }

  @Test func savingSendsTheSegmentsAndBringsTheSetAsideMessageBack() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    await composer.edit(
      try message("q1", "Old", images: ["/c/s1/p.png"], files: ["/c/s1/a.txt"]), windows: false,
      request: daemon.request
    ) { _ in }
    composer.remove(composer.attachments[1].id)
    composer.draft = chip(composer.attachments[0]) + "New text"
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }

    let update = daemon.updates.first
    #expect(update?.message == "q1")
    #expect(update?.segments == [.image(.init(path: "/c/s1/p.png")), .text(.init(text: "New text"))])
    #expect(update?.command == false)
    #expect(composer.editing == nil)
    #expect(composer.draft == "half written")
    #expect(composer.attachments.isEmpty)
    #expect(daemon.modes.map(\.mode) == [.manual, .whenIdle])
  }

  @Test func savingSendsTheWholeMessageWhereAnythingChangedAndNoSegmentsWhereNothingDid() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(
      try message("q1", "Old", mode: "manual", images: ["/c/s1/p.png"], files: ["/c/s1/a.txt"]), windows: false,
      request: daemon.request
    ) { _ in }
    composer.draft = composer.draft.replacingOccurrences(of: "Old", with: "New")
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(
      daemon.updates.last?.segments == [
        .image(.init(path: "/c/s1/p.png")), .text(.init(text: "New")), .file(.init(path: "/c/s1/a.txt")),
      ])

    await composer.edit(
      try message("q1", "Old", mode: "manual", images: ["/c/s1/p.png"], files: ["/c/s1/a.txt"]), windows: false,
      request: daemon.request
    ) { _ in }
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(daemon.updates.last?.segments == nil)

    await composer.edit(
      try message("q1", "Old", mode: "manual", images: ["/c/s1/p.png"], files: ["/c/s1/a.txt"]), windows: false,
      request: daemon.request
    ) { _ in }
    let added = ready("/c/s1/b.txt")
    composer.attachments.append(added)
    composer.draft += " " + chip(added)
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(
      daemon.updates.last?.segments == [
        .image(.init(path: "/c/s1/p.png")), .text(.init(text: "Old")), .file(.init(path: "/c/s1/a.txt")),
        .text(.init(text: " ")), .file(.init(path: "/c/s1/b.txt")),
      ])
  }

  @Test func savingALoneSlashCommandSavesItAsACommandWhereTheAgentTakesThem() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1", "Run", mode: "manual"), windows: false, request: daemon.request) { _ in }
    composer.draft = "  /compact keep it short \n"
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(daemon.updates.last?.command == true)
    #expect(daemon.updates.last?.segments == [.text(.init(text: "/compact keep it short"))])

    await composer.edit(try message("q1", "Run", mode: "manual"), windows: false, request: daemon.request) { _ in }
    composer.draft = "/compact"
    var plain = queueing
    plain.takesCommands = false
    await composer.saveEdit(capabilities: plain, request: daemon.request) { _ in }
    #expect(daemon.updates.last?.command == false)
    #expect(daemon.updates.last?.segments == [.text(.init(text: "/compact"))])
  }

  @Test func savingKeepsWhatWasAddedWhileTheSaveWasOutAfterTheSetAsideMessage() async throws {
    let daemon = QueueDaemon()
    daemon.held = ["update_queued_message"]
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    await composer.edit(try message("q1", mode: "manual"), windows: false, request: daemon.request) { _ in }
    composer.draft = "New"
    let save = Task { await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in } }
    await eventually { daemon.waiting["update_queued_message"] != nil }
    composer.quote("a line")
    let late = ready("/c/s1/late.txt")
    composer.attachments.append(late)
    daemon.release("update_queued_message")
    await save.value
    #expect(composer.editing == nil)
    #expect(composer.draft == "half written\n> a line\n")
    #expect(composer.attachments == [late])
  }

  @Test func savingWithoutAnEditOrWithNothingLeftSendsNothing() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "text"
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(daemon.updates.isEmpty)

    await composer.edit(try message("q1", mode: "manual"), windows: false, request: daemon.request) { _ in }
    composer.draft = "  "
    composer.attachments = []
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(daemon.updates.isEmpty)
    #expect(composer.editing?.message == "q1")
  }

  @Test func aRefusedSaveKeepsTheEditAndIsToldAsAnAlertNotInPlace() async throws {
    let daemon = QueueDaemon()
    daemon.refusals["update_queued_message"] = DaemonError(code: "queued_message_sending", message: "Sending.")
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "New"
    var told: [String] = []
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { told.append($0.code) }
    #expect(composer.editing?.message == "q1")
    #expect(composer.draft == "New")
    #expect(told == ["queued_message_sending"])
    #expect(composer.refusal == nil)
  }

  @Test func aDroppedConnectionKeepsTheEditWithoutARefusal() async throws {
    let daemon = QueueDaemon()
    daemon.dropped = ["update_queued_message"]
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1", mode: "manual"), windows: false, request: daemon.request) { _ in }
    composer.draft = "New"
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(composer.editing?.message == "q1")
    #expect(composer.draft == "New")
    #expect(composer.refusal == nil)
    #expect(!composer.sending)
  }

  @Test func aMessageThatLeavesTheQueueEndsTheEditKeepingTheEditorsTextAsNew() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "edited text"
    composer.queueChanged([try message("q1")])
    #expect(composer.editing != nil)
    composer.queueChanged([try message("q2")])
    #expect(composer.editing == nil)
    #expect(composer.draft == "half written\nedited text")
  }

  @Test func aMessageThatLeavesTheQueueKeepsTheEditorsFilesAfterTheSetAsideOnes() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "half"
    composer.attachments = [ready("/run/s1/a.txt")]
    await composer.edit(
      try message("q1", "Run", mode: "manual", files: ["/c/s1/x.txt"]), windows: false, request: daemon.request
    ) { _ in }
    composer.queueChanged([])
    #expect(composer.editing == nil)
    #expect(composer.attachments.map(\.path) == ["/run/s1/a.txt", "/c/s1/x.txt"])
    #expect(composer.draft == "half\nRun" + chip(composer.attachments[1]))
  }

  @Test func withNothingSetAsideAMessageThatLeftLeavesJustTheEditorsText() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1", "Run", mode: "manual"), windows: false, request: daemon.request) { _ in }
    composer.draft = "Run it twice"
    composer.queueChanged([])
    #expect(composer.draft == "Run it twice")
  }

  @Test func editingAnotherMessageEndsTheFirstEditAndKeepsTheSameMessageAside() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    await composer.edit(try message("q2", "Second", mode: "manual"), windows: false, request: daemon.request) { _ in }
    #expect(composer.editing?.message == "q2")
    #expect(composer.editing?.setAside.draft == "half written")
    #expect(composer.draft == "Second")
    // q1 held back, then put back as the edit moved on.
    #expect(daemon.modes.map { "\($0.message):\($0.mode.rawValue)" } == ["q1:manual", "q1:when_idle"])
  }

  @Test func whatIsSentWhileAnEditBeganLeavesTheSetAsideMessage() async throws {
    let daemon = QueueDaemon()
    daemon.held = ["create_queued_message"]
    let composer = SessionComposer(session: "s1")
    composer.draft = "first"
    let send = Task {
      await composer.send(capabilities: queueing, mode: .now, request: daemon.request)
    }
    await eventually { daemon.waiting["create_queued_message"] != nil }
    await composer.edit(try message("q1", mode: "manual"), windows: false, request: daemon.request) { _ in }
    daemon.release("create_queued_message")
    await send.value
    #expect(composer.editing?.setAside.draft == "")
    #expect(composer.draft == "Check the logs")
  }

  // MARK: - A queued message changed elsewhere

  private func content(_ text: String, command: Bool = false) -> ControlInput.QueuedMessageBase {
    .init(segments: [.text(.init(text: text))], command: command)
  }

  @Test func theSaveAndThePutBackModeCarryTheContentTheyAreFor() async throws {
    let daemon = QueueDaemon()
    daemon.stored = .init(segments: [.text(.init(text: "New, as stored"))], command: false)
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1", "Old"), windows: false, request: daemon.request) { _ in }
    composer.draft = "New"
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(daemon.updates.map(\.base) == [content("Old")])
    // Holding back needs none; the mode comes back for what the save stored.
    #expect(daemon.modes.map(\.mode) == [.manual, .whenIdle])
    #expect(daemon.modes.map(\.base) == [nil, content("New, as stored")])

    await composer.edit(try message("q2", "Second"), windows: false, request: daemon.request) { _ in }
    composer.draft = "Not saved"
    await composer.endEdit(request: daemon.request) { _ in }
    #expect(daemon.modes.last?.mode == .whenIdle)
    #expect(daemon.modes.last?.base == content("Second"))
  }

  @Test func theBaseHoldsEverySegmentAsTheDaemonSentIt() async throws {
    let segments = [
      F.textSegment("  Look at "), F.mentionSegment("file", label: "a b.rs", content: "'src/a b.rs'"),
      F.imageSegment("/c/s1/p.png"), F.fileSegment("/c/s1/a.txt"), F.textSegment(" now\n"),
    ]
    let fields = F.queuedMessage(id: "q1", text: "", ["segments": segments])
    let queued = try JSONDecoder().decode(ControlOutput.QueuedMessage.self, from: Data(F.frame(fields).utf8))
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(queued, windows: false, request: daemon.request) { _ in }
    await composer.endEdit(request: daemon.request) { _ in }
    #expect(
      daemon.modes.last?.base
        == .init(
          segments: [
            .text(.init(text: "  Look at ")),
            .mention(.init(mention: .file, label: "a b.rs", content: "'src/a b.rs'")),
            .image(.init(path: "/c/s1/p.png")), .file(.init(path: "/c/s1/a.txt")), .text(.init(text: " now\n")),
          ], command: false))
  }

  @Test(arguments: [false, true]) func aMessageChangedElsewhereEndsTheEditKeptAsNewAndKeepsItsMode(
    commandOnly: Bool
  ) async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    await composer.edit(try message("q1", "/compact"), windows: false, request: daemon.request) { _ in }
    composer.draft = "mine"
    // Its mode alone is no change to its content.
    composer.queueChanged([try message("q1", "/compact", mode: "manual")])
    #expect(composer.editing != nil)

    var changed = try message("q1", commandOnly ? "/compact" : "theirs", mode: "manual")
    changed.command = commandOnly
    composer.queueChanged([changed])
    #expect(composer.editing == nil)
    #expect(composer.draft == "half written\nmine")
    #expect(composer.editKeptUntold)
    // A Save or Cancel tapped as the edit ended sends nothing.
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    await composer.endEdit(request: daemon.request) { _ in }
    #expect(daemon.updates.isEmpty)
    #expect(daemon.modes.map(\.mode) == [.manual])
  }

  @Test func aSaveRefusedForAConflictKeepsTheEditAsNewAndLeavesTheModeAlone() async throws {
    let daemon = QueueDaemon()
    daemon.refusals["update_queued_message"] = DaemonError(code: "write_conflict", message: "Changed.")
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "mine"
    var told: [String] = []
    // The conflict comes before the change is seen here.
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { told.append($0.code) }
    #expect(told == ["write_conflict"])
    #expect(composer.editing == nil)
    #expect(composer.draft == "half written\nmine")
    #expect(composer.editKeptUntold)
    #expect(!composer.sending)
    composer.queueChanged([try message("q1", "theirs", mode: "manual")])
    #expect(composer.draft == "half written\nmine")
    #expect(daemon.modes.map(\.mode) == [.manual])
  }

  @Test func aModeNotPutBackForAMessageChangedMeanwhileIsNotTold() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    var told: [String] = []
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { told.append($0.code) }
    daemon.refusals["set_queued_message_mode"] = DaemonError(code: "write_conflict", message: "Changed.")
    await composer.endEdit(request: daemon.request) { told.append($0.code) }
    #expect(told.isEmpty)
    #expect(daemon.modes.count == 2)
  }

  @Test(arguments: [false, true]) func aMessageReplacedAfterTheSaveStoredItKeepsItsMode(confirms: Bool) async throws {
    let daemon = QueueDaemon()
    daemon.held = ["update_queued_message"]
    if confirms { daemon.stored = .init(segments: [.text(.init(text: "mine"))], command: false) }
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "mine"
    let save = Task { await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in } }
    await eventually { daemon.waiting["update_queued_message"] != nil }
    composer.queueChanged([try message("q1", "mine", mode: "manual")])
    composer.queueChanged([try message("q1", "theirs", mode: "manual")])
    daemon.release("update_queued_message")
    await save.value
    #expect(composer.editing == nil)
    #expect(composer.draft.isEmpty)
    #expect(daemon.modes.map(\.mode) == [.manual])
  }

  @Test(arguments: ["Check the logs", "New"]) func aSaveGetsTheModeBackWhicheverOfItsReplyAndBroadcastComesFirst(
    shown: String
  ) async throws {
    let daemon = QueueDaemon()
    daemon.held = ["update_queued_message"]
    daemon.stored = .init(segments: [.text(.init(text: "New"))], command: false)
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "New"
    let save = Task { await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in } }
    await eventually { daemon.waiting["update_queued_message"] != nil }
    composer.queueChanged([try message("q1", shown, mode: "manual")])
    daemon.release("update_queued_message")
    await save.value
    #expect(composer.editing == nil)
    #expect(!composer.editKeptUntold)
    #expect(daemon.modes.map(\.mode) == [.manual, .whenIdle])
    #expect(daemon.modes.last?.base == content("New"))
  }

  @Test func aDaemonThatPredatesTheCheckGetsTheModeBackForACommandItStoredAsOneText() async throws {
    let daemon = QueueDaemon()
    daemon.held = ["update_queued_message"]
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "/review " + ComposerDraft.marker(.mention(.init(kind: .file, label: "a.rs", content: "src/a.rs")))
    let save = Task { await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in } }
    await eventually { daemon.waiting["update_queued_message"] != nil }
    var stored = try message("q1", "/review src/a.rs", mode: "manual")
    stored.command = true
    composer.queueChanged([stored])
    daemon.release("update_queued_message")
    await save.value
    #expect(daemon.modes.map(\.mode) == [.manual, .whenIdle])
  }

  @Test func aRowTappedBeforeItsMessageChangedIsNotEdited() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "half written"
    let tapped = try message("q1")
    composer.queueChanged([try message("q1", "theirs")])
    await composer.edit(tapped, windows: false, request: daemon.request) { _ in }
    composer.queueChanged([])
    await composer.edit(tapped, windows: false, request: daemon.request) { _ in }
    #expect(composer.editing == nil)
    #expect(composer.draft == "half written")
    #expect(daemon.requests.isEmpty)
  }

  @Test func aDaemonThatPredatesTheCheckGetsTheModeBackThoughItMovedAnAddedFile() async throws {
    let daemon = QueueDaemon()
    daemon.held = ["update_queued_message"]
    let composer = SessionComposer(session: "s1")
    await composer.edit(
      try message("q1", "Old", files: ["/c/s1/a.txt"]), windows: false, request: daemon.request
    ) { _ in }
    let added = ready("/run/s1/b.txt")
    composer.attachments.append(added)
    composer.draft += chip(added)
    let save = Task { await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in } }
    await eventually { daemon.waiting["update_queued_message"] != nil }
    composer.queueChanged([try message("q1", "Old", mode: "manual", files: ["/c/s1/a.txt", "/c/s1/b.txt"])])
    daemon.release("update_queued_message")
    await save.value
    #expect(composer.editing == nil)
    #expect(daemon.modes.map(\.mode) == [.manual, .whenIdle])
  }

  @Test func whileASaveIsOutTheEditIsNeitherCancelledNorLeftForAnother() async throws {
    let daemon = QueueDaemon()
    daemon.held = ["update_queued_message"]
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "mine"
    let save = Task { await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in } }
    await eventually { daemon.waiting["update_queued_message"] != nil }
    #expect(composer.editing?.saving == true)
    await composer.endEdit(request: daemon.request) { _ in }
    await composer.edit(try message("q2"), windows: false, request: daemon.request) { _ in }
    #expect(composer.editing?.message == "q1")
    // Put back now, the mode could send the message as it was before the save.
    #expect(daemon.modes.map(\.mode) == [.manual])
    daemon.release("update_queued_message")
    await save.value
    #expect(daemon.modes.map { "\($0.message):\($0.mode.rawValue)" } == ["q1:manual", "q1:when_idle"])
  }

  @Test func anEditCancelledBeforeItsMessageWasHeldBackDoesNotHoldItAfterwards() async throws {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    daemon.held = ["set_queued_message_mode"]
    let second = try message("q2")
    let edit = Task { await composer.edit(second, windows: false, request: daemon.request) { _ in } }
    // The first edit's mode is on its way back when the second is cancelled.
    await eventually { daemon.waiting["set_queued_message_mode"] != nil }
    daemon.held = []
    await composer.endEdit(request: daemon.request) { _ in }
    daemon.release("set_queued_message_mode")
    await edit.value
    #expect(
      daemon.modes.map { "\($0.message):\($0.mode.rawValue)" } == ["q1:manual", "q1:when_idle", "q2:when_idle"])
  }

  @Test func anEditOvertakenWhileANewMessageGoesOutIsKeptWhenAnotherEditBegins() async throws {
    let daemon = QueueDaemon()
    daemon.held = ["create_queued_message"]
    let composer = SessionComposer(session: "s1")
    composer.draft = "first"
    let send = Task {
      await composer.send(capabilities: queueing, mode: .now, request: daemon.request)
    }
    await eventually { daemon.waiting["create_queued_message"] != nil }
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "mine"
    composer.queueChanged([try message("q1", "theirs", mode: "manual"), try message("q2", mode: "manual")])
    await composer.edit(try message("q2", mode: "manual"), windows: false, request: daemon.request) { _ in }
    #expect(composer.editKeptUntold)
    #expect(daemon.modes.map(\.mode) == [.manual])
    daemon.release("create_queued_message")
    await send.value
    #expect(composer.editing?.message == "q2")
    #expect(composer.editing?.setAside.draft == "mine")
  }

  @Test func aSaveLostWithTheConnectionSendsNothingAgain() async throws {
    let daemon = QueueDaemon()
    daemon.dropped = ["update_queued_message"]
    let composer = SessionComposer(session: "s1")
    await composer.edit(try message("q1"), windows: false, request: daemon.request) { _ in }
    composer.draft = "mine"
    await composer.saveEdit(capabilities: queueing, request: daemon.request) { _ in }
    #expect(composer.editing?.saving == false)
    let before = daemon.requests.count
    // The reconnected daemon shows another client's change.
    composer.queueChanged([try message("q1", "theirs", mode: "manual")])
    #expect(composer.draft == "mine")
    #expect(composer.editing == nil)
    #expect(daemon.requests.count == before)
  }

  // MARK: - Acting on queued messages

  @Test func eachRowActionSendsItsRequestAndHandsBackOnlyARefusal() async {
    let daemon = QueueDaemon()
    let composer = SessionComposer(session: "s1")
    #expect(await composer.sendQueuedNow("q1", request: daemon.request) == nil)
    #expect(await composer.withdrawQueued("q1", request: daemon.request) == nil)
    #expect(await composer.moveQueued("q1", to: -1, request: daemon.request) == nil)
    #expect(await composer.moveQueued("q1", to: 2, request: daemon.request) == nil)
    #expect(await composer.setSendMode(.manual, request: daemon.request) == nil)
    // A move before the first place is the first place.
    #expect(
      daemon.requests == [
        .sendQueuedMessage(.init(session: "s1", message: "q1")),
        .withdrawQueuedMessage(.init(session: "s1", message: "q1")),
        .moveQueuedMessage(.init(session: "s1", message: "q1", position: 0)),
        .moveQueuedMessage(.init(session: "s1", message: "q1", position: 2)),
        .setSessionSendMode(.init(session: "s1", mode: .manual)),
      ])

    let tags = ["send_queued_message", "withdraw_queued_message", "move_queued_message", "set_session_send_mode"]
    for tag in tags { daemon.refusals[tag] = DaemonError(code: "refused_\(tag)", message: "No.") }
    #expect(await composer.sendQueuedNow("q1", request: daemon.request)?.code == "refused_send_queued_message")
    #expect(await composer.withdrawQueued("q1", request: daemon.request)?.code == "refused_withdraw_queued_message")
    #expect(await composer.moveQueued("q1", to: 2, request: daemon.request)?.code == "refused_move_queued_message")
    #expect(await composer.setSendMode(.manual, request: daemon.request)?.code == "refused_set_session_send_mode")

    // A dropped connection is no refusal.
    daemon.refusals = [:]
    daemon.dropped = Set(tags)
    #expect(await composer.sendQueuedNow("q1", request: daemon.request) == nil)
    #expect(await composer.withdrawQueued("q1", request: daemon.request) == nil)
    #expect(await composer.moveQueued("q1", to: 1, request: daemon.request) == nil)
    #expect(await composer.setSendMode(.whenIdle, request: daemon.request) == nil)
    #expect(daemon.requests.count == 13)
  }

  @Test func anExcerptIsTheTextOnOneLine() throws {
    #expect(MessageSegments.line(try message("q", "  Fix\n\n the   tests  ")) == [.text("Fix the tests")])
  }

  @Test func aPathsNameIsItsLastPart() {
    #expect(HostPath.basename("/c/s1/a b.png", windows: false) == "a b.png")
    #expect(HostPath.basename(#"C:\c\s1\a.png"#, windows: true) == "a.png")
    // A backslash is part of a name on a Unix host, and a path with no name is its root.
    #expect(HostPath.basename(#"/c/a\b.png"#, windows: false) == #"a\b.png"#)
    #expect(HostPath.basename("/", windows: false) == "/")
    #expect(HostPath.basename(#"C:\"#, windows: true) == #"C:\"#)
  }

  // MARK: - Where the composer shows

  @Test func theComposerShowsForALiveSessionAndAnInterruptedOneWithAQueueOnly() throws {
    for status in ["starting", "working", "waiting_user", "dormant", "idle"] {
      #expect(SessionStatuses.offersComposer(try sessionRecord(["status": status]), queueOffered: false))
    }
    let interrupted = try sessionRecord(["status": "interrupted"])
    #expect(SessionStatuses.offersComposer(interrupted, queueOffered: true))
    #expect(!SessionStatuses.offersComposer(interrupted, queueOffered: false))
    for status in ["archived", "hibernating"] {
      #expect(!SessionStatuses.offersComposer(try sessionRecord(["status": status]), queueOffered: true))
    }
  }

  // MARK: - The field while a message is on its way

  @Test func typingWritesTheDraftExceptWhileAMessageIsOnItsWay() async {
    let daemon = QueueDaemon()
    daemon.held = ["create_queued_message"]
    let composer = SessionComposer(session: "s1")
    #expect(composer.type("first") == "first")
    #expect(composer.draft == "first")
    let send = Task {
      await composer.send(capabilities: queueing, mode: .now, request: daemon.request)
    }
    await eventually { daemon.waiting["create_queued_message"] != nil }
    // What is typed meanwhile is not kept: the field is to show the draft again.
    #expect(composer.type("first and more") == "first")
    #expect(composer.draft == "first")
    // A quote still appends.
    composer.quote("a line")
    #expect(composer.type(composer.draft) == composer.draft)
    daemon.release("create_queued_message")
    await send.value
    #expect(composer.draft == "> a line\n")
    #expect(composer.type("next") == "next")
    #expect(composer.draft == "next")
  }

  @Test func aDaemonWithoutTheQueueKeepsWhatAQuoteAddedWhileTheMessageWasOut() async {
    let daemon = QueueDaemon()
    daemon.held = ["send_message"]
    let composer = SessionComposer(session: "s1")
    composer.draft = "first"
    let send = Task { await composer.send(capabilities: .none, request: daemon.request) }
    await eventually { daemon.waiting["send_message"] != nil }
    composer.quote("a line")
    daemon.release("send_message")
    await send.value
    #expect(daemon.requests == [.sendMessage(.init(session: "s1", segments: [.text(.init(text: "first"))]))])
    #expect(composer.draft == "> a line\n")
  }

  // MARK: - Moving VoiceOver focus on as a row leaves

  @Test func aHandOffStandsWhileFocusIsInItsRowOrWentWithIt() {
    let handoff = QueueHandoff(id: "q2", index: 1)
    #expect(handoff.stands(focusRow: "q2", queued: ["q1", "q2", "q3"]))
    // Focus moved to another row, the field, or something unbound (nil) while the message is still queued.
    #expect(!handoff.stands(focusRow: "q1", queued: ["q1", "q2", "q3"]))
    #expect(!handoff.stands(focusRow: nil, queued: ["q1", "q2", "q3"]))
    // A nil that comes as the message has left is focus going with its row.
    #expect(handoff.stands(focusRow: nil, queued: ["q1", "q3"]))
    #expect(!handoff.stands(focusRow: "q1", queued: ["q1", "q3"]))
  }

  @Test func focusGoesToTheRowNowInPlaceElseTheOneBeforeElseTheField() {
    let handoff = QueueHandoff(id: "q2", index: 1)
    #expect(handoff.target(after: ["q1", "q2", "q3"]) == nil)
    #expect(handoff.target(after: ["q1", "q3"]) == .menu("q3"))
    #expect(handoff.target(after: ["q1"]) == .menu("q1"))
    #expect(handoff.target(after: []) == .field)
  }

  // MARK: - Uploads while a queued message is edited

  private static let limits = ControlOutput.AttachmentLimits(maxBytes: 1024 * 1024, maxPartBytes: 1024)

  @Test func aFileOfTheMessageSetAsideGoesOnUploadingWhileAQueuedMessageIsEdited() async throws {
    let daemon = ComposerDaemon()
    var release: CheckedContinuation<Void, Never>?
    daemon.beforeCreate = { await withCheckedContinuation { release = $0 } }
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    let composer = SessionComposer(session: "s1")
    let capabilities = ComposerCapabilities(
      takesImages: false, takesCommands: false, attachmentLimits: Self.limits, queueOffered: true)
    composer.attach(
      DataAttachmentSource(Data("hello".utf8)), name: "notes.txt", imageFormat: nil, capabilities: capabilities,
      request: request, failed: { _ in })
    await eventually { release != nil }
    await composer.edit(try message("q1", mode: "manual"), windows: false, request: request) { _ in }
    #expect(composer.editing?.setAside.attachments.count == 1)
    release?.resume()
    await eventually { composer.editing?.setAside.attachments.allSatisfy { $0.path != nil } == true }

    await composer.endEdit(request: request) { _ in }
    #expect(composer.attachments.count == 1)
    #expect(composer.attachments.first?.path == "/home/me/.octoboard/run/s1/attachments/notes.txt")
  }

  @Test func aFileOfTheMessageSetAsideThatFailsToUploadIsToldAndLeavesIt() async throws {
    let daemon = ComposerDaemon()
    daemon.refuseSave = DaemonError(code: "upload_unavailable", message: "Gone.")
    var release: CheckedContinuation<Void, Never>?
    daemon.beforeCreate = { await withCheckedContinuation { release = $0 } }
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    let composer = SessionComposer(session: "s1")
    let capabilities = ComposerCapabilities(
      takesImages: false, takesCommands: false, attachmentLimits: Self.limits, queueOffered: true)
    var told: [String] = []
    composer.attach(
      DataAttachmentSource(Data("hello".utf8)), name: "notes.txt", imageFormat: nil, capabilities: capabilities,
      request: request, failed: { told.append($0.code) })
    await eventually { release != nil }
    await composer.edit(try message("q1", mode: "manual"), windows: false, request: request) { _ in }
    release?.resume()
    await eventually { composer.editing?.setAside.attachments.isEmpty == true }
    #expect(told == ["upload_unavailable"])

    await composer.endEdit(request: request) { _ in }
    #expect(composer.attachments.isEmpty)
  }
}

/// How the device routes the queue's events and notices to its composers and its alerts.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ComposerQueueEventTests {
  @Test func theQueueEventEndsAnEditWhoseMessageLeft() async throws {
    let link = ScriptedLink(deviceID: "d") { _ in }
    let terminals = DeviceTerminals(client: DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter()))
    let composer = terminals.composer("s1")
    await composer.edit(try message("q1"), windows: false, request: QueueDaemon().request) { _ in }
    terminals.handle(try event(F.sessionMessageQueue(session: "s1", messages: [])))
    #expect(composer.editing == nil)
    #expect(composer.draft == "Check the logs")
  }

  @Test func aSnapshotThatNoLongerHoldsTheEditedMessageEndsTheEdit() async throws {
    let link = ScriptedLink(deviceID: "d") { _ in }
    let terminals = DeviceTerminals(client: DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter()))
    let composer = terminals.composer("s1")
    composer.draft = "half written"
    await composer.edit(try message("q1"), windows: false, request: QueueDaemon().request) { _ in }
    func snapshot(holding id: String?) throws -> ControlOutput.Event {
      try event(
        F.snapshot(
          messageQueues: id.map {
            [F.messageQueue(session: "s1", messages: [F.queuedMessage(id: $0, text: "Check the logs")])]
          }
            ?? []))
    }
    terminals.handle(try snapshot(holding: "q1"))
    #expect(composer.editing?.message == "q1")
    terminals.handle(try snapshot(holding: nil))
    #expect(composer.editing == nil)
    #expect(composer.draft == "half written\nCheck the logs")
  }

  /// The records the generator writes for a failure notice that hands back the user's text, and for another.
  private static let records: [String: DaemonCodeRecord] = [
    "queued_message_discarded": DaemonCodeRecord(failureNotice: true, alertTitle: true, detailLabel: true),
    "message_not_sent": DaemonCodeRecord(
      variant: DaemonVariantRule(
        literals: ["once"],
        tree: .choice(param: "submit_retry", branches: ["=once": .leaf("retry")], otherwise: .leaf(nil))),
      failureNotice: true, acknowledgedVariants: ["retry"]),
    "message_sent_with_draft": DaemonCodeRecord(alertTitle: true, detailLabel: true, acknowledgedNotice: true),
    "message_acceptance_unconfirmed": DaemonCodeRecord(alertTitle: true, acknowledgedNotice: true),
    "message_cleared_after_cancel": DaemonCodeRecord(failureNotice: true, alertTitle: true, detailLabel: true),
    "message_not_taken": DaemonCodeRecord(failureNotice: true, alertTitle: true, detailLabel: true),
  ]

  /// A device whose store holds the session `s1` in `status`, and its terminals.
  private func device(_ status: String, queue: Bool = true) throws -> (DeviceTerminals, ErrorCenter) {
    let errors = ErrorCenter()
    let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d") { _ in }, errors: errors)
    client.store.apply(
      try event(
        F.snapshot(
          sessions: [F.session(id: "s1", workspace: "c1", title: "A", status: status)],
          messageQueues: queue ? [] : nil)))
    return (DeviceTerminals(client: client, codeRecords: Self.records), errors)
  }

  private func notice(
    _ code: String, detail: String? = nil, params extra: [String: String] = [:]
  ) throws -> ControlOutput.Event {
    var params = extra
    if let detail { params["detail"] = detail }
    return try event(
      F.frame(["type": "session_notice", "session": "s1", "code": code, "params": params, "message": "Notice."]))
  }

  @Test func aDroppedQueuedMessageOfAnArchivedSessionComesBackInAnAlertToCopy() throws {
    let (terminals, errors) = try device("archived")
    terminals.handle(try notice("queued_message_discarded", detail: "Check the logs\n/c/s1/a.txt"))
    #expect(errors.current?.error.code == "queued_message_discarded")
    #expect(errors.current?.title == nil)
    #expect(errors.current?.content == "Check the logs\n/c/s1/a.txt")
    #expect(errors.current?.session == "s1")
    #expect(terminals.composer("s1").notices.isEmpty)
  }

  @Test func eachFailureNoticeOfASessionWithoutAComposerGetsItsOwnAlert() throws {
    let (terminals, errors) = try device("archived")
    terminals.handle(try notice("queued_message_discarded", detail: "first"))
    terminals.handle(try notice("queued_message_discarded", detail: "second"))
    // A failure notice that hands back no text of the user's carries no content.
    terminals.handle(try notice("message_not_sent", detail: "diagnostics"))
    #expect(errors.queue.map(\.content) == ["first", "second", nil])
    // A dropped message that carried nothing to copy still raises its alert, with no content.
    terminals.handle(try notice("queued_message_discarded"))
    #expect(errors.queue.count == 4)
    #expect(errors.queue.last?.content == nil)
  }

  @Test func aWarningToAcknowledgeOfASessionWithoutAComposerIsAnAlertAsAFailureIs() throws {
    let (terminals, errors) = try device("archived")
    var toasts = 0
    terminals.client.onNotice = { _, _ in toasts += 1 }
    terminals.handle(try notice("message_acceptance_unconfirmed"))
    terminals.handle(try notice("message_sent_with_draft", detail: "draft"))
    #expect(errors.queue.map(\.error.code) == ["message_acceptance_unconfirmed", "message_sent_with_draft"])
    #expect(errors.queue.map(\.content) == [nil, "draft"])
    #expect(toasts == 0)
  }

  @Test func aCodeIsAWarningAsAWholeOrInTheVariantsItsRecordNames() throws {
    let notSent = try #require(Self.records["message_not_sent"])
    #expect(notSent.isAcknowledged(["submit_retry": "once"]))
    #expect(!notSent.isAcknowledged([:]))
    #expect(!notSent.isAcknowledged(["submit_retry": "none"]))
    #expect(try #require(Self.records["message_sent_with_draft"]).isAcknowledged([:]))
    #expect(!(try #require(Self.records["message_not_taken"]).isAcknowledged([:])))
    let json = #"{"failureNotice":true,"acknowledgedVariants":["retry"]}"#
    let decoded = try JSONDecoder().decode(DaemonCodeRecord.self, from: Data(json.utf8))
    #expect(decoded == DaemonCodeRecord(failureNotice: true, acknowledgedVariants: ["retry"]))
  }

  @Test func anyOtherNoticeOfASessionWithoutAComposerIsShownAsAToast() throws {
    for (status, queue) in [("archived", true), ("interrupted", false)] {
      let (terminals, errors) = try device(status, queue: queue)
      var shown: [(DaemonError, String)] = []
      terminals.client.onNotice = { shown.append(($0, $1)) }
      terminals.handle(try notice("message_held", detail: "x"))
      #expect(shown.map(\.0) == [DaemonError(code: "message_held", params: ["detail": "x"], message: "Notice.")])
      #expect(shown.map(\.1) == ["s1"])
      // Neither an alert nor kept for the composer, which would tell it a second time should it show again.
      #expect(errors.queue.isEmpty)
      #expect(terminals.composer("s1").notices.isEmpty)
    }
    // A session that shows the composer keeps it there.
    let (terminals, _) = try device("idle")
    var shown = 0
    terminals.client.onNotice = { _, _ in shown += 1 }
    terminals.handle(try notice("message_held"))
    #expect(shown == 0)
    #expect(terminals.composer("s1").notices.map(\.code) == ["message_held"])
  }

  @Test func aFailureNoticeOfASessionThatShowsTheComposerStaysInPlace() throws {
    for (status, queue) in [("idle", true), ("interrupted", true), ("idle", false)] {
      let (terminals, errors) = try device(status, queue: queue)
      terminals.handle(try notice("message_not_sent"))
      #expect(errors.queue.isEmpty)
      #expect(terminals.composer("s1").notices.map(\.code) == ["message_not_sent"])
    }
    // An interrupted session shows none to a daemon without the queue, nor does a session the store no longer holds.
    let (terminals, errors) = try device("interrupted", queue: false)
    terminals.handle(try notice("message_not_sent"))
    terminals.handle(
      try event(
        F.frame([
          "type": "session_notice", "session": "gone", "code": "message_not_sent", "params": [String: String](),
          "message": "Notice.",
        ])))
    #expect(errors.queue.map(\.session) == ["s1", "gone"])
  }

  @Test func aDraftSentWithAMessageComesBackInAnAlertThoughTheComposerShows() throws {
    for status in ["idle", "working", "interrupted"] {
      let (terminals, errors) = try device(status)
      let draft = "  first line\n\nsecond line\n"
      terminals.handle(try notice("message_sent_with_draft", detail: draft))
      // A second one neither replaces the first nor its text.
      terminals.handle(try notice("message_sent_with_draft", detail: "another draft"))
      // One that could not read the input box has nothing to copy, and is an alert all the same.
      terminals.handle(try notice("message_sent_with_draft", params: ["held": "message"]))
      #expect(errors.queue.map(\.content) == [draft, "another draft", nil])
      #expect(errors.queue.allSatisfy { $0.session == "s1" && $0.title == nil })
      #expect(terminals.composer("s1").notices.isEmpty)
      errors.dismissCurrent()
      #expect(errors.current?.content == "another draft")
    }
  }

  @Test func aMessageKeptOnItsRowOrTakenBackLaterStaysInPlace() throws {
    let (terminals, errors) = try device("idle")
    terminals.handle(try notice("message_cleared_after_cancel", detail: "text", params: ["queue": "back"]))
    terminals.handle(try notice("message_not_taken", detail: "text"))
    #expect(errors.queue.isEmpty)
    #expect(terminals.composer("s1").notices.map(\.code) == ["message_cleared_after_cancel", "message_not_taken"])
    terminals.handle(
      try event(
        F.frame([
          "type": "session_notice_withdrawn", "session": "s1", "code": "message_not_taken", "detail": "text",
        ])))
    #expect(terminals.composer("s1").notices.map(\.code) == ["message_cleared_after_cancel"])
  }

  @Test func aReportedFailureCarriesContentAndASessionOnlyWhereTheCallerGaveThem() {
    let errors = ErrorCenter()
    let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: errors)
    let error = DaemonError(code: "file_not_found", message: "Not found")
    client.report(error, title: "Title")
    client.report(error, title: nil, content: "copy me", session: "s1")
    client.report(error, title: "Dialog step", keepTitle: true)
    #expect(errors.queue.map(\.content) == [nil, "copy me", nil])
    #expect(errors.queue.map(\.title) == ["Title", nil, "Dialog step"])
    #expect(errors.queue.map(\.session) == [nil, "s1", nil])
    #expect(errors.queue.map(\.keepTitle) == [false, false, true])
  }

  @Test func aFailedRequestIsReportedOnlyWhenTheDaemonRefusedIt() {
    let errors = ErrorCenter()
    let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: errors)
    client.report(RequestError.connectionLost, title: "Title")
    client.report(RequestError.notConnected, title: "Title")
    #expect(errors.queue.isEmpty)
    client.report(RequestError.daemon(DaemonError(code: "file_not_found", message: "Not found")), title: "Title")
    #expect(errors.queue.map(\.title) == ["Title"])
  }

  @Test func theCodeRecordsReadTheNoticeFieldsTheGeneratorWrites() throws {
    let json = #"{"queued_message_discarded":{"failureNotice":true,"alertTitle":true,"detailLabel":true},"x":{}}"#
    let records = try JSONDecoder().decode([String: DaemonCodeRecord].self, from: Data(json.utf8))
    #expect(
      records["queued_message_discarded"] == DaemonCodeRecord(failureNotice: true, alertTitle: true, detailLabel: true))
    #expect(records["x"] == DaemonCodeRecord())
  }
}
