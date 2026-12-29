import Foundation
import OctoboardProtocol
import OctoboardTestSupport
import Testing

@testable import OctoboardClient

/// Answers the requests of the composer as a daemon would, recording them.
@MainActor
final class ComposerDaemon {
  var requests: [ControlInput.RequestBody] = []
  var refusePart: DaemonError?
  var refuseSave: DaemonError?
  /// Held before each part is answered, so a test can act while an upload is under way.
  var beforePart: (() async -> Void)?
  /// Held before an upload is created, so a test can see what waits while it is under way.
  var beforeCreate: (() async -> Void)?

  func handle(_ body: ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event {
    requests.append(body)
    switch body {
    case .createAttachmentUpload:
      await beforeCreate?()
      return .attachmentUploadCreated(.init(id: "r", upload: "a1"))
    case .writeAttachmentPart:
      await beforePart?()
      if let refusePart { throw .daemon(refusePart) }
      return .ack(.init(id: "r"))
    case .saveAttachment:
      if let refuseSave { throw .daemon(refuseSave) }
      return .attachmentSaved(.init(id: "r", path: "/home/me/.octoboard/run/s1/attachments/notes.txt"))
    case .createPastedImageUpload:
      return .pastedImageUploadCreated(.init(id: "r", upload: "p1"))
    case .savePastedImage:
      return .pastedImageSaved(.init(id: "r", path: "/home/me/.octoboard/run/s1/pasted/paste-1-0.png"))
    default:
      return .ack(.init(id: "r"))
    }
  }

  var parts: [ControlInput.RequestBody.WriteAttachmentPart] {
    requests.compactMap { if case .writeAttachmentPart(let part) = $0 { part } else { nil } }
  }

  var deleted: [String] {
    requests.compactMap { if case .deleteAttachmentUpload(let delete) = $0 { delete.upload } else { nil } }
  }
}

private let limits = ControlOutput.AttachmentLimits(maxBytes: 100 * 1024 * 1024, maxPartBytes: 1024 * 1024)
private let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) + Data(repeating: 1, count: 40)

/// A source whose reads fail from `failingAt` on.
private struct BrokenSource: AttachmentSource {
  struct Unreadable: Error {}
  let size: Int
  let failingAt: Int

  func read(offset: Int, count: Int) throws -> Data {
    if offset >= failingAt { throw Unreadable() }
    return Data(repeating: 0, count: count)
  }
}

@MainActor
@Suite struct AttachmentUploadTests {
  @Test func aFileGoesUpInPartsWithItsProgressAndIsSaved() async throws {
    let daemon = ComposerDaemon()
    let part = AttachmentUpload.partBytes(limits)
    let data = Data(repeating: 3, count: part * 2 + 5)
    var progress: [Int] = []
    let path = try await AttachmentUpload.save(
      DataAttachmentSource(data), name: "notes.txt", session: "s1", limits: limits,
      request: { body throws(RequestError) in try await daemon.handle(body) }, progress: { progress.append($0) })
    #expect(path == "/home/me/.octoboard/run/s1/attachments/notes.txt")
    #expect(daemon.requests.first == .createAttachmentUpload(.init(session: "s1", name: "notes.txt", size: data.count)))
    #expect(daemon.parts.map(\.offset) == [0, part, part * 2])
    #expect(daemon.parts.map { Data(base64Encoded: $0.data)!.count } == [part, part, 5])
    #expect(progress == [0, part, part * 2, data.count])
    #expect(daemon.requests.last == .saveAttachment(.init(session: "s1", upload: "a1")))
    #expect(daemon.deleted.isEmpty)
  }

  @Test func aPartIsAtMost256KiBAndNeverMoreThanTheDaemonTakes() {
    #expect(AttachmentUpload.partBytes(limits) == AttachmentUpload.preferredPartBytes)
    let kib = 1024
    #expect(AttachmentUpload.partBytes(.init(maxBytes: 100 * kib * kib, maxPartBytes: 1024 * kib)) == 256 * kib)
    #expect(AttachmentUpload.partBytes(.init(maxBytes: 100 * kib * kib, maxPartBytes: 256 * kib)) == 256 * kib)
    #expect(AttachmentUpload.partBytes(.init(maxBytes: 100 * kib * kib, maxPartBytes: 64 * kib)) == 64 * kib)
    #expect(AttachmentUpload.partBytes(.init(maxBytes: 100 * kib * kib, maxPartBytes: 1)) == 1)
  }

  @Test func aFileOfExactlyTheDaemonsLimitIsTaken() async throws {
    let daemon = ComposerDaemon()
    let small = ControlOutput.AttachmentLimits(maxBytes: 4, maxPartBytes: 2)
    let path = try await AttachmentUpload.save(
      DataAttachmentSource(Data(count: 4)), name: "a", session: "s1", limits: small,
      request: { body throws(RequestError) in try await daemon.handle(body) })
    #expect(!path.isEmpty)
    #expect(daemon.parts.map(\.offset) == [0, 2])
  }

  @Test func anEmptyOrTooLargeFileIsRefusedBeforeAnythingIsSent() async {
    let daemon = ComposerDaemon()
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    await #expect(throws: AttachmentUpload.Failure.empty) {
      try await AttachmentUpload.save(
        DataAttachmentSource(Data()), name: "a", session: "s1", limits: limits, request: request)
    }
    let small = ControlOutput.AttachmentLimits(maxBytes: 4, maxPartBytes: 2)
    await #expect(throws: AttachmentUpload.Failure.tooLarge(limit: 4)) {
      try await AttachmentUpload.save(
        DataAttachmentSource(Data(count: 5)), name: "a", session: "s1", limits: small, request: request)
    }
    #expect(daemon.requests.isEmpty)
  }

  @Test func aRefusedPartOrSaveDiscardsTheUpload() async {
    let daemon = ComposerDaemon()
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    daemon.refusePart = DaemonError(code: "upload_parts_mismatch", message: "mismatch")
    await #expect(throws: AttachmentUpload.Failure.request(.daemon(daemon.refusePart!))) {
      try await AttachmentUpload.save(
        DataAttachmentSource(Data([1])), name: "a", session: "s1", limits: limits, request: request)
    }
    #expect(daemon.deleted == ["a1"])

    daemon.refusePart = nil
    daemon.refuseSave = DaemonError(code: "upload_unavailable", message: "gone")
    await #expect(throws: AttachmentUpload.Failure.request(.daemon(daemon.refuseSave!))) {
      try await AttachmentUpload.save(
        DataAttachmentSource(Data([1])), name: "a", session: "s1", limits: limits, request: request)
    }
    #expect(daemon.deleted == ["a1", "a1"])
  }

  @Test func anUnreadableFileDiscardsTheUpload() async {
    let daemon = ComposerDaemon()
    let source = BrokenSource(
      size: AttachmentUpload.preferredPartBytes * 2, failingAt: AttachmentUpload.preferredPartBytes)
    await #expect(throws: AttachmentUpload.Failure.unreadable) {
      try await AttachmentUpload.save(source, name: "a", session: "s1", limits: limits) { body throws(RequestError) in
        try await daemon.handle(body)
      }
    }
    #expect(daemon.parts.count == 1)
    #expect(daemon.deleted == ["a1"])
  }

  @Test func aCancelledUploadStopsBeforeItsNextPartAndIsDiscarded() async {
    let daemon = ComposerDaemon()
    let data = Data(count: AttachmentUpload.preferredPartBytes * 3)
    let task = Task {
      try await AttachmentUpload.save(DataAttachmentSource(data), name: "a", session: "s1", limits: limits) {
        body throws(RequestError) in try await daemon.handle(body)
      }
    }
    daemon.beforePart = { task.cancel() }
    await #expect(throws: AttachmentUpload.Failure.cancelled) { try await task.value }
    #expect(daemon.parts.count == 1)
    #expect(daemon.deleted == ["a1"])
    #expect(!daemon.requests.contains { if case .saveAttachment = $0 { true } else { false } })
  }

  @Test func imagesGoAsImagesWhereTheAgentTakesThemUpToTenOfTenMiBAndAnythingElseAsAFile() {
    let route = {
      (format: PastedImage.Format?, size: Int, takes: Bool, held: Int, limits: ControlOutput.AttachmentLimits?) in
      AttachmentRoute.of(imageFormat: format, size: size, takesImages: takes, imagesHeld: held, limits: limits)
    }
    #expect(route(.png, 10, true, 0, limits) == .messageImage)
    #expect(route(.png, 10, true, 0, nil) == .messageImage)
    // An agent that takes no images gets the image as a file to read.
    #expect(route(.png, 10, false, 0, limits) == .file)
    // An image over the pasted-image limit of 10 MiB, or past the message's ten, is a file.
    #expect(AttachmentRoute.maxImagesPerMessage == 10)
    #expect(route(.jpeg, 10 * 1024 * 1024, true, 0, limits) == .messageImage)
    #expect(route(.jpeg, 10 * 1024 * 1024 + 1, true, 0, limits) == .file)
    #expect(route(.jpeg, 10, true, 9, limits) == .messageImage)
    #expect(route(.jpeg, 10, true, 10, limits) == .file)
    #expect(route(nil, 10, true, 0, limits) == .file)
    // A daemon that takes no attachments takes only images, and only for an agent that takes them.
    #expect(route(nil, 10, true, 0, nil) == nil)
    #expect(route(.png, 10, false, 0, nil) == nil)
  }

  @Test func capabilitiesAreReadFromTheSessionsProviderAndTheDaemonsSnapshot() throws {
    typealias F = ProtocolFixtures
    var provider = F.provider(id: "claude", label: "Claude Code")
    var declared = provider["capabilities"] as! F.Fields
    declared["message_images"] = true
    declared["slash_commands"] = true
    provider["capabilities"] = declared
    let session = F.session(id: "s1", workspace: "c1", title: "Work")
    let store = DeviceStore()
    let snapshot = F.snapshot(
      sessions: [session], providers: [provider], attachments: ["max_bytes": 1000, "max_part_bytes": 100])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    let capabilities = ComposerCapabilities.of(try #require(store.sessions["s1"]), in: store)
    #expect(
      capabilities
        == .init(takesImages: true, takesCommands: true, attachmentLimits: .init(maxBytes: 1000, maxPartBytes: 100)))

    // A daemon that predates attachments sends none, and a provider it does not serve offers nothing.
    let bare = F.snapshot(sessions: [F.session(id: "s2", workspace: "c1", title: "Other", ["agent": "pi"])])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(bare.utf8)))
    #expect(ComposerCapabilities.of(try #require(store.sessions["s2"]), in: store) == .none)
  }

  @Test func aTerminalTakesAPastedImageOnlyForAnAgentThatTakesImages() throws {
    typealias F = ProtocolFixtures
    var takes = F.provider(id: "claude", label: "Claude Code")
    var declared = takes["capabilities"] as! F.Fields
    declared["message_images"] = true
    takes["capabilities"] = declared
    var refuses = F.provider(id: "codex", label: "Codex")
    var none = refuses["capabilities"] as! F.Fields
    none["message_images"] = false
    refuses["capabilities"] = none
    let sessions = [
      F.session(id: "s1", workspace: "c1", title: "Images"),
      F.session(id: "s2", workspace: "c1", title: "No images", ["agent": "codex"]),
      F.session(id: "s3", workspace: "c1", title: "Not served", ["agent": "pi"]),
    ]
    let store = DeviceStore()
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self, from: Data(F.snapshot(sessions: sessions, providers: [takes, refuses]).utf8)))
    #expect(PastedImage.isTaken(by: try #require(store.sessions["s1"]), in: store))
    #expect(!PastedImage.isTaken(by: try #require(store.sessions["s2"]), in: store))
    #expect(!PastedImage.isTaken(by: try #require(store.sessions["s3"]), in: store))
  }

  @Test func photosAttachWhereImagesOrFilesGoAndFilesOnlyWhereTheDaemonTakesThem() {
    let images = ComposerCapabilities(takesImages: true, takesCommands: false, attachmentLimits: nil)
    #expect(images.canAttachImages && !images.canAttachFiles)
    let files = ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits)
    #expect(files.canAttachImages && files.canAttachFiles)
    #expect(!ComposerCapabilities.none.canAttachImages && !ComposerCapabilities.none.canAttachFiles)
  }
}

/// Holds whoever waits on it until it is opened.
@MainActor
final class Gate {
  private var open = false
  private var waiting: [CheckedContinuation<Void, Never>] = []

  func wait() async {
    guard !open else { return }
    await withCheckedContinuation { waiting.append($0) }
  }

  func release() {
    open = true
    for waiter in waiting { waiter.resume() }
    waiting = []
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct UploadSlotsTests {
  @Test func atMostTwoOfAKindAreInFlightAndTheNextWaitsItsTurn() async {
    let slots = UploadSlots()
    #expect(await slots.acquire(.attachment))
    #expect(await slots.acquire(.attachment))
    // Images are counted apart.
    #expect(await slots.acquire(.image))
    #expect(slots.inFlight(.attachment) == 2)
    let waiter = Task { await slots.acquire(.attachment) }
    await eventually { slots.waiters(.attachment) == 1 }
    slots.release(.attachment)
    // The slot released goes to the upload waiting for it, so two stay in flight.
    #expect(await waiter.value)
    #expect(slots.waiters(.attachment) == 0)
    #expect(slots.inFlight(.attachment) == 2)
  }

  @Test func aWaiterCancelledBeforeItsTurnTakesNoSlot() async {
    let slots = UploadSlots()
    _ = await slots.acquire(.attachment)
    _ = await slots.acquire(.attachment)
    let waiter = Task { await slots.acquire(.attachment) }
    await eventually { slots.waiters(.attachment) == 1 }
    waiter.cancel()
    #expect(await waiter.value == false)
    #expect(slots.waiters(.attachment) == 0)
    slots.release(.attachment)
    #expect(slots.inFlight(.attachment) == 1)
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ComposerSendingTests {
  @Test func aSlashCommandGoesAsACommandWhereTheProviderRunsThem() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "  /compact keep the plan  "
    let commands = ComposerCapabilities(takesImages: false, takesCommands: true, attachmentLimits: nil)
    await composer.send(
      capabilities: commands, request: { body throws(RequestError) in try await daemon.handle(body) })
    #expect(daemon.requests == [.sendCommand(.init(session: "s1", command: "/compact keep the plan"))])
    #expect(composer.draft.isEmpty)

    // Without the capability the text goes as a message, as it always has.
    composer.draft = "/compact"
    await composer.send(request: { body throws(RequestError) in try await daemon.handle(body) })
    #expect(daemon.requests.last == .sendMessage(.init(session: "s1", segments: [.text(.init(text: "/compact"))])))
  }

  @Test func onlyAOneLineSlashAndNameIsACommand() {
    #expect(SlashCommand.command(in: "/review") == "/review")
    #expect(SlashCommand.command(in: "/mcp:tool arg") == "/mcp:tool arg")
    #expect(SlashCommand.command(in: "/usr/bin is missing") == nil)
    #expect(SlashCommand.command(in: "/") == nil)
    #expect(SlashCommand.command(in: "/ review") == nil)
    #expect(SlashCommand.command(in: "/review\nthen more") == nil)
    #expect(SlashCommand.command(in: "please /review") == nil)
  }

  @Test func aRefusedCommandKeepsTheDraftAndItsNoticeIsToldOnce() async {
    let composer = SessionComposer(session: "s1")
    composer.draft = "/revew"
    let refusal = DaemonError(
      code: "command_not_found", params: ["agent": "claude", "command": "/revew"], message: "no such command")
    composer.noticed(.init(session: "s1", code: "command_not_found", params: refusal.params, message: refusal.message))
    let commands = ComposerCapabilities(takesImages: false, takesCommands: true, attachmentLimits: nil)
    await composer.send(
      capabilities: commands, request: { _ throws(RequestError) in throw .daemon(refusal) })
    #expect(composer.draft == "/revew")
    #expect(composer.refusal == refusal)
    #expect(composer.shownNotices.isEmpty)
    composer.clearRefusal()
    #expect(composer.shownNotices.map(\.code) == ["command_not_found"])
  }

  @Test func attachedImagesGoInTheMessageAndFilesAsTheirPaths() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    let capabilities = ComposerCapabilities(takesImages: true, takesCommands: true, attachmentLimits: limits)
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    var failures: [DaemonError] = []
    composer.attach(
      DataAttachmentSource(png), name: "shot.png", imageFormat: .png, capabilities: capabilities, request: request,
      failed: { failures.append($0) })
    composer.attach(
      DataAttachmentSource(Data("hello".utf8)), name: "notes.txt", imageFormat: nil, capabilities: capabilities,
      request: request, failed: { failures.append($0) })
    #expect(composer.attachments.map(\.route) == [.messageImage, .file])
    #expect(!composer.canSend)
    await eventually { composer.attachments.allSatisfy { $0.path != nil } }
    #expect(composer.canSend)

    // Each is placed at the end of the draft where no editor shows.
    let chips = composer.attachments.map { ComposerDraft.marker(.attachment($0.id)) + " " }
    #expect(composer.draft == chips.joined())

    // A slash command with attachments is a message, not a command; each goes where its chip stands.
    composer.draft = "/look at these " + composer.draft
    await composer.send(capabilities: capabilities, request: request)
    #expect(
      daemon.requests.last
        == .sendMessage(
          .init(
            session: "s1",
            segments: [
              .text(.init(text: "/look at these ")),
              .image(.init(path: "/home/me/.octoboard/run/s1/pasted/paste-1-0.png")),
              .text(.init(text: " ")),
              .file(.init(path: "/home/me/.octoboard/run/s1/attachments/notes.txt")),
            ])))
    #expect(composer.attachments.isEmpty)
    #expect(composer.draft.isEmpty)
    #expect(failures.isEmpty)
  }

  @Test func aMessageOfAttachmentsAloneNeedsNoText() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    let capabilities = ComposerCapabilities(takesImages: true, takesCommands: false, attachmentLimits: nil)
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    composer.attach(
      DataAttachmentSource(png), name: "shot.png", imageFormat: .png, capabilities: capabilities, request: request,
      failed: { _ in })
    await eventually { composer.canSend }
    await composer.send(capabilities: capabilities, request: request)
    #expect(
      daemon.requests.last
        == .sendMessage(
          .init(
            session: "s1", segments: [.image(.init(path: "/home/me/.octoboard/run/s1/pasted/paste-1-0.png"))])))
  }

  @Test func aRefusedSendKeepsTheDraftAndEveryAttachment() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    let capabilities = ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits)
    let upload: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    composer.attach(
      DataAttachmentSource(Data("hello".utf8)), name: "notes.txt", imageFormat: nil, capabilities: capabilities,
      request: upload, failed: { _ in })
    await eventually { composer.canSend }
    composer.draft = "Read this"
    let refusal = DaemonError(code: "session_waiting_for_user", message: "waiting")
    await composer.send(
      capabilities: capabilities, request: { _ throws(RequestError) in throw .daemon(refusal) })
    #expect(composer.refusal == refusal)
    #expect(composer.draft == "Read this")
    #expect(composer.attachments.count == 1)
    #expect(composer.canSend)

    // A dropped connection keeps them too, and says nothing.
    composer.clearRefusal()
    await composer.send(
      capabilities: capabilities, request: { _ throws(RequestError) in throw .connectionLost })
    #expect(composer.refusal == nil)
    #expect(composer.draft == "Read this")
    #expect(composer.attachments.count == 1)
  }

  @Test func aFileThatIsEmptyOrOverTheLimitIsToldAndNotHeld() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    let capabilities = ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits)
    var failures: [DaemonError] = []
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    composer.attach(
      DataAttachmentSource(Data()), name: "empty.log", imageFormat: nil, capabilities: capabilities, request: request,
      failed: { failures.append($0) })
    let small = ControlOutput.AttachmentLimits(maxBytes: 2 * 1024 * 1024, maxPartBytes: 1024 * 1024)
    composer.attach(
      DataAttachmentSource(Data(count: 2 * 1024 * 1024 + 1)), name: "big.mov", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: small),
      request: request, failed: { failures.append($0) })
    await eventually { composer.attachments.isEmpty }
    #expect(failures.map(\.code).sorted() == ["dropped_file_empty", "dropped_file_too_large"])
    #expect(failures.first { $0.code == "dropped_file_empty" }?.params == ["name": "empty.log"])
    #expect(failures.first { $0.code == "dropped_file_too_large" }?.params == ["name": "big.mov", "limit_mib": "2"])
    #expect(daemon.requests.isEmpty)
  }

  @Test func anUploadCutOffByTheConnectionIsDroppedWithoutAMessage() async {
    let composer = SessionComposer(session: "s1")
    var failures: [DaemonError] = []
    composer.attach(
      DataAttachmentSource(Data("x".utf8)), name: "notes.txt", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits),
      request: { _ throws(RequestError) in throw .connectionLost }, failed: { failures.append($0) })
    await eventually { composer.attachments.isEmpty }
    #expect(failures.isEmpty)
  }

  @Test func progressFollowsTheBytesTheDaemonHasTaken() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    let part = AttachmentUpload.partBytes(limits)
    var seen: [Double] = []
    daemon.beforePart = {
      if let attachment = composer.attachments.first { seen.append(attachment.fraction) }
    }
    composer.attach(
      DataAttachmentSource(Data(count: part * 2)), name: "big.bin", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits),
      request: { body throws(RequestError) in try await daemon.handle(body) }, failed: { _ in })
    await eventually { composer.canSend }
    // Before the first part nothing is taken; before the second, half is.
    #expect(seen == [0, 0.5])
    #expect(composer.attachments[0].fraction == 1)
  }

  @Test func aFileThatCannotGoAnywhereIsToldAndNotHeld() {
    let composer = SessionComposer(session: "s1")
    var failures: [DaemonError] = []
    composer.attach(
      DataAttachmentSource(Data("x".utf8)), name: "notes.txt", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: true, takesCommands: false, attachmentLimits: nil),
      request: { _ throws(RequestError) in .ack(.init(id: "r")) }, failed: { failures.append($0) })
    #expect(composer.attachments.isEmpty)
    #expect(failures.map(\.code) == ["dropped_file_images_only"])
    #expect(failures.first?.params == ["name": "notes.txt", "limit_mib": "10"])
  }

  @Test(arguments: [false, true])
  func aRefusedUploadLeavesOnlyTheOriginalText(reusesSpace: Bool) async throws {
    let daemon = ComposerDaemon()
    daemon.refuseSave = DaemonError(code: "session_not_running", message: "not running")
    let composer = SessionComposer(session: "s1")
    let original = reusesSpace ? "see now" : "see\nnow"
    composer.draft = original
    composer.placer = { [unowned composer] marker in
      let inserted = reusesSpace ? String(marker.dropLast()) : marker
      let index = composer.draft.index(composer.draft.startIndex, offsetBy: 3)
      composer.draft.insert(contentsOf: inserted, at: index)
      return !reusesSpace
    }
    var failures: [DaemonError] = []
    composer.attach(
      DataAttachmentSource(Data("x".utf8)), name: "notes.txt", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits),
      request: { body throws(RequestError) in try await daemon.handle(body) }, failed: { failures.append($0) })
    let id = try #require(composer.attachments.first?.id)
    let marker = ComposerDraft.marker(.attachment(id))
    #expect(composer.draft == "see" + marker + (reusesSpace ? " now" : " \nnow"))
    await eventually { composer.attachments.isEmpty }
    #expect(composer.draft == original)
    #expect(failures == [daemon.refuseSave!])
  }

  @Test func theDevicesComposersStartAtMostTwoUploadsOfAKindAndTheRestWait() async {
    let daemon = ComposerDaemon()
    let gate = Gate()
    daemon.beforeCreate = { await gate.wait() }
    let slots = UploadSlots()
    let first = SessionComposer(session: "s1", slots: slots)
    let second = SessionComposer(session: "s2", slots: slots)
    let capabilities = ComposerCapabilities(takesImages: true, takesCommands: false, attachmentLimits: limits)
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    for name in ["a.txt", "b.txt"] {
      first.attach(
        DataAttachmentSource(Data("x".utf8)), name: name, imageFormat: nil, capabilities: capabilities,
        request: request, failed: { _ in })
    }
    second.attach(
      DataAttachmentSource(Data("x".utf8)), name: "c.txt", imageFormat: nil, capabilities: capabilities,
      request: request, failed: { _ in })
    second.attach(
      DataAttachmentSource(png), name: "shot.png", imageFormat: .png, capabilities: capabilities, request: request,
      failed: { _ in })
    let creates = { daemon.requests.filter { if case .createAttachmentUpload = $0 { true } else { false } }.count }
    await eventually { creates() == 2 && second.attachments.last?.path != nil }
    // The third file waits for a slot; the image, counted apart, went at once.
    #expect(second.attachments.first?.state == .waiting(total: 1))
    #expect(slots.inFlight(.attachment) == 2)
    gate.release()
    await eventually { (first.attachments + second.attachments).allSatisfy { $0.path != nil } }
    #expect(creates() == 3)
    #expect(slots.inFlight(.attachment) == 0)
  }

  @Test func discardingCancelsEveryUploadOfAGoneSession() async {
    let daemon = ComposerDaemon()
    let gate = Gate()
    daemon.beforeCreate = { await gate.wait() }
    let slots = UploadSlots()
    let composer = SessionComposer(session: "s1", slots: slots)
    let capabilities = ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits)
    var failures: [DaemonError] = []
    for name in ["a.txt", "b.txt", "c.txt"] {
      composer.attach(
        DataAttachmentSource(Data("x".utf8)), name: name, imageFormat: nil, capabilities: capabilities,
        request: { body throws(RequestError) in try await daemon.handle(body) }, failed: { failures.append($0) })
    }
    await eventually { daemon.requests.count == 2 }
    composer.discard()
    #expect(composer.attachments.isEmpty)
    gate.release()
    await eventually { daemon.deleted.count == 2 }
    // The two under way are discarded on the daemon, the waiting one never starts, and nothing is told.
    #expect(daemon.requests.filter { if case .createAttachmentUpload = $0 { true } else { false } }.count == 2)
    #expect(!daemon.requests.contains { if case .saveAttachment = $0 { true } else { false } })
    #expect(failures.isEmpty)
    await eventually { slots.inFlight(.attachment) == 0 }
  }

  @Test func anImageWhoseBytesCannotBeReadIsToldAndNotHeld() {
    let composer = SessionComposer(session: "s1")
    var failures: [DaemonError] = []
    composer.attach(
      BrokenSource(size: 10, failingAt: 0), name: "shot.png", imageFormat: .png,
      capabilities: ComposerCapabilities(takesImages: true, takesCommands: false, attachmentLimits: limits),
      request: { _ throws(RequestError) in .ack(.init(id: "r")) }, failed: { failures.append($0) })
    #expect(composer.attachments.isEmpty)
    #expect(failures == [SessionComposer.unreadable("shot.png")])
    #expect(failures.first?.params == ["name": "shot.png"])
  }

  @Test func anInteractionFailureNoticeIsShownInTheComposer() {
    let composer = SessionComposer(session: "s1")
    composer.noticed(.init(session: "s1", code: "interaction_answer_failed", params: [:], message: "failed"))
    composer.noticed(.init(session: "s1", code: "message_not_written", params: [:], message: "not written"))
    #expect(composer.shownNotices.map(\.code) == ["interaction_answer_failed", "message_not_written"])
  }

  @Test func removingAnUploadUnderWayCancelsAndDiscardsIt() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    var failures: [DaemonError] = []
    var removed = false
    daemon.beforePart = {
      guard !removed, let id = composer.attachments.first?.id else { return }
      removed = true
      composer.remove(id)
    }
    composer.attach(
      DataAttachmentSource(Data(count: AttachmentUpload.preferredPartBytes * 3)), name: "big.bin", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits),
      request: { body throws(RequestError) in try await daemon.handle(body) }, failed: { failures.append($0) })
    await eventually { daemon.deleted == ["a1"] }
    #expect(daemon.deleted == ["a1"])
    #expect(composer.attachments.isEmpty)
    #expect(failures.isEmpty)
    #expect(daemon.parts.count == 1)
  }

  @Test func aFileAttachedWhileAMessageIsOutGoesAtTheEndAndStaysOnceItHasGone() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    var placed: [String] = []
    composer.placer = {
      placed.append($0)
      return false
    }
    let capabilities = ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits)
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    composer.draft = "hello"
    var attached = false
    let send = Task {
      await composer.send(
        capabilities: capabilities,
        request: { body throws(RequestError) in
          if case .sendMessage = body, !attached {
            attached = true
            composer.attach(
              DataAttachmentSource(Data("x".utf8)), name: "late.txt", imageFormat: nil, capabilities: capabilities,
              request: request, failed: { _ in })
          }
          return try await daemon.handle(body)
        })
    }
    await send.value
    // Not handed to the editor, whose text is read-only meanwhile, but put in the draft, where it stays.
    #expect(placed.isEmpty)
    let id = composer.attachments.first?.id
    #expect(composer.attachments.map(\.name) == ["late.txt"])
    #expect(ComposerDraft.placedAttachments(in: composer.draft) == [id].compactMap { $0 })
  }

  @Test func anAttachmentIsHeldBeforeItsChipIsPlaced() {
    let composer = SessionComposer(session: "s1")
    var heldWhenPlaced: [String] = []
    composer.placer = { [unowned composer] in
      heldWhenPlaced = composer.attachments.map(\.name)
      return $0.hasSuffix(" ")
    }
    composer.attach(
      DataAttachmentSource(Data("x".utf8)), name: "notes.txt", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits),
      request: { _ throws(RequestError) in throw .connectionLost }, failed: { _ in })
    #expect(heldWhenPlaced == ["notes.txt"])
  }

  @Test func anUploadWhoseChipWasDeletedIsCancelledOnceTheMessageGoes() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    let capabilities = ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits)
    let request: SessionComposer.Request = { body throws(RequestError) in try await daemon.handle(body) }
    var failures: [DaemonError] = []
    var deleting = false
    daemon.beforePart = {
      guard !deleting else { return }
      deleting = true
      // The chip deleted, then the message sent while the file is still on its way.
      composer.draft = "hello"
      await composer.send(capabilities: capabilities, request: request)
    }
    composer.attach(
      DataAttachmentSource(Data(count: AttachmentUpload.preferredPartBytes * 3)), name: "big.bin", imageFormat: nil,
      capabilities: capabilities, request: request, failed: { failures.append($0) })
    await eventually { daemon.deleted == ["a1"] }
    #expect(composer.attachments.isEmpty)
    #expect(failures.isEmpty)
    #expect(daemon.requests.contains(.sendMessage(.init(session: "s1", segments: [.text(.init(text: "hello"))]))))
  }

  @Test func aRefusedUploadWhoseChipWasDeletedLeavesWithoutAWord() async {
    let daemon = ComposerDaemon()
    daemon.refuseSave = DaemonError(code: "session_not_running", message: "not running")
    let composer = SessionComposer(session: "s1")
    var failures: [DaemonError] = []
    daemon.beforeCreate = { composer.draft = "" }
    composer.attach(
      DataAttachmentSource(Data("x".utf8)), name: "notes.txt", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits),
      request: { body throws(RequestError) in try await daemon.handle(body) }, failed: { failures.append($0) })
    await eventually { composer.attachments.isEmpty }
    #expect(failures.isEmpty)
    // Its chip gone from the text for good, an undo must not bring it back.
    #expect(composer.histories == 1)
  }

  @Test func aLoneSlashCommandKeepsItsMentionsAsMentionsAndSendCommandWritesThemAsText() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    let mention = ComposerDraft.marker(.mention(.init(kind: .file, label: "a.rs", content: "src/a.rs")))
    composer.draft = "  /review " + mention + "  "
    var commands = ComposerCapabilities(takesImages: false, takesCommands: true, attachmentLimits: nil)
    #expect(
      composer.queuedFields(capabilities: commands).segments == [
        .text(.init(text: "/review ")), .mention(.init(mention: .file, label: "a.rs", content: "src/a.rs")),
      ])
    #expect(composer.queuedFields(capabilities: commands).command)
    await composer.send(
      capabilities: commands, request: { body throws(RequestError) in try await daemon.handle(body) })
    #expect(daemon.requests == [.sendCommand(.init(session: "s1", command: "/review src/a.rs"))])
    commands.takesCommands = false
    composer.draft = "/review " + mention
    #expect(!composer.queuedFields(capabilities: commands).command)
  }

  @Test func eachTextToWriteAfreshIsCounted() async {
    let daemon = ComposerDaemon()
    let composer = SessionComposer(session: "s1")
    composer.draft = "hello"
    await composer.send(request: { body throws(RequestError) in try await daemon.handle(body) })
    #expect(composer.histories == 1)
    composer.quote("more")
    composer.addContext("src/a.rs")
    #expect(composer.histories == 1)
  }

  @Test func aRefusedUploadSetAsideIsToldWithoutTouchingTheEditedTextsHistory() async {
    let daemon = ComposerDaemon()
    daemon.refuseSave = DaemonError(code: "session_not_running", message: "not running")
    let composer = SessionComposer(session: "s1")
    var failures: [DaemonError] = []
    daemon.beforeCreate = {
      // A queued message's edit begins while the file is on its way: the new message is set aside, chip and all.
      composer.editing = QueueEdit(
        message: "q", loaded: "", base: .init(segments: [], command: false),
        setAside: .init(draft: composer.draft, attachments: composer.attachments),
        restoreMode: nil)
      composer.draft = ""
      composer.attachments = []
    }
    composer.attach(
      DataAttachmentSource(Data("x".utf8)), name: "notes.txt", imageFormat: nil,
      capabilities: ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: limits),
      request: { body throws(RequestError) in try await daemon.handle(body) }, failed: { failures.append($0) })
    await eventually { composer.editing?.setAside.attachments.isEmpty == true }
    #expect(failures == [daemon.refuseSave!])
    #expect(composer.histories == 0)
    #expect(composer.editing?.setAside.draft == "")
  }

  @Test func nothingIsRemovedWhileAMessageIsOnItsWay() async {
    let composer = SessionComposer(session: "s1")
    let attachment = ComposerAttachment(id: UUID(), name: "n.txt", route: .file, state: .ready(path: "/run/n.txt"))
    composer.attachments = [attachment]
    composer.draft = "a" + ComposerDraft.marker(.attachment(attachment.id))
    var removedWhileSending = false
    await composer.send(
      request: { _ throws(RequestError) in
        composer.remove(attachment.id)
        removedWhileSending = composer.attachments.isEmpty
        return .ack(.init(id: "r"))
      })
    #expect(!removedWhileSending)
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ComposerQuestionAttachmentTests {
  @Test func aFailedAttachmentFromAnEarlierQuestionSetCleansTheInheritedAnswer() async throws {
    let content = ControlOutput.PageContent(
      body: [.section(.init(children: [.textarea(.init(name: "notes", label: "Notes"))], heading: "Report"))])
    let initial = ControlOutput.QuestionSet(id: "q1", sessionId: "s1", content: content, createdAt: 0)
    let replacement = ControlOutput.QuestionSet(id: "q2", sessionId: "s1", content: content, createdAt: 1)
    let first = ProtocolFixtures.session(
      id: "s1", workspace: "c1", title: "Work", status: "waiting_user",
      ["pending_question_set": ["id": initial.id, "status_beneath": "idle"]])
    let next = ProtocolFixtures.session(
      id: "s1", workspace: "c1", title: "Work", status: "waiting_user",
      ["pending_question_set": ["id": replacement.id, "status_beneath": "idle", "supersedes": initial.id]])
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(ProtocolFixtures.snapshot(sessions: [first]))
      connection.setOnSend { request, connection in
        if case .getQuestionSet = request.body {
          connection.deliver(.questionSet(.init(id: request.id, session: "s1", questionSet: replacement)))
        } else {
          connection.deliver(ProtocolFixtures.ack(id: request.id))
        }
      }
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    defer { client.stop() }
    await eventually { client.store.sessions["s1"]?.pendingQuestionSet?.id == initial.id }
    let oldSession = try #require(client.store.sessions["s1"])
    let oldEntry = try #require(client.questions.offered(oldSession))

    let added = ComposerAttachment(
      id: UUID(), name: "first.txt", route: .file, state: .waiting(total: 1), addedSpace: true)
    let reused = ComposerAttachment(id: UUID(), name: "second.txt", route: .file, state: .waiting(total: 1))
    let addedChip = ComposerDraft.marker(.attachment(added.id))
    let reusedChip = ComposerDraft.marker(.attachment(reused.id))
    var draft = QuestionDraft(initial)
    draft[text: "notes"] = "see" + addedChip + " \nnotes" + reusedChip + " now"
    draft.attachments["notes"] = [added, reused]
    client.questions.edit(oldEntry, draft: draft)

    let connection = try #require(link.current)
    connection.deliver(ProtocolFixtures.sessionUpserted(next))
    await eventually { client.store.sessions["s1"]?.pendingQuestionSet?.id == replacement.id }
    let newSession = try #require(client.store.sessions["s1"])
    let newEntry = try #require(client.questions.offered(newSession))
    await newEntry.load(on: client)
    #expect(newEntry.draft?[text: "notes"] == draft[text: "notes"])
    #expect(newEntry.draft?.attachments["notes"] == [added, reused])

    draft[text: "notes"] = "see\nnotes now"
    draft.attachments["notes"] = []
    client.questions.edit(oldEntry, draft: draft)
    #expect(newEntry.draft?[text: "notes"] == "see\nnotes now")
    #expect(newEntry.draft?.attachments["notes"] == [])
  }
}
