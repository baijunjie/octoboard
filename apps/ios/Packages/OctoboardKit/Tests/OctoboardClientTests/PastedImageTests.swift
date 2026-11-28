import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@MainActor
@Suite struct PastedImageTests {
  /// Answers the requests of an upload as a daemon would, recording them.
  final class Daemon {
    var requests: [ControlInput.RequestBody] = []
    var refuseCreate: DaemonError?
    var refusePart: DaemonError?

    func handle(_ body: ControlInput.RequestBody) throws(RequestError) -> ControlOutput.Event {
      requests.append(body)
      switch body {
      case .createPastedImageUpload:
        if let refuseCreate { throw .daemon(refuseCreate) }
        return .pastedImageUploadCreated(.init(id: "r", upload: "u1"))
      case .writePastedImagePart:
        if let refusePart { throw .daemon(refusePart) }
        return .ack(.init(id: "r"))
      case .savePastedImage:
        return .pastedImageSaved(.init(id: "r", path: "/home/me/.octoboard/run/s1/pasted/paste-1-0.png"))
      default:
        return .ack(.init(id: "r"))
      }
    }
  }

  @Test func anImageGoesUpInPartsAndIsSavedFromTheUpload() async throws {
    let daemon = Daemon()
    let data = Data(repeating: 7, count: PastedImage.partBytes * 2 + 10)
    let path = try await PastedImage.save(data, session: "s1") { body throws(RequestError) in try daemon.handle(body) }
    #expect(path == "/home/me/.octoboard/run/s1/pasted/paste-1-0.png")
    guard case .createPastedImageUpload(let create) = daemon.requests.first else { Issue.record(); return }
    #expect(create.size == data.count)
    let parts = daemon.requests.compactMap { if case .writePastedImagePart(let part) = $0 { part } else { nil } }
    #expect(parts.map(\.offset) == [0, PastedImage.partBytes, PastedImage.partBytes * 2])
    #expect(parts.map { Data(base64Encoded: $0.data)!.count } == [PastedImage.partBytes, PastedImage.partBytes, 10])
    #expect(daemon.requests.last == .savePastedImage(.init(session: "s1", upload: "u1")))
  }

  @Test func progressIsTheBytesTheDaemonHasTakenAfterEachPart() async throws {
    let daemon = Daemon()
    let data = Data(repeating: 7, count: PastedImage.partBytes + 10)
    var progress: [Int] = []
    _ = try await PastedImage.save(
      data, session: "s1", request: { body throws(RequestError) in try daemon.handle(body) },
      progress: { progress.append($0) })
    #expect(progress == [PastedImage.partBytes, data.count])
  }

  @Test func aCancelledSaveStopsBeforeItsNextPartAndDiscardsTheUpload() async {
    final class Box { var task: Task<String, any Error>? }
    let box = Box()
    let daemon = Daemon()
    box.task = Task {
      try await PastedImage.save(Data(count: PastedImage.partBytes * 3), session: "s1") { body throws(RequestError) in
        if case .writePastedImagePart = body { box.task?.cancel() }
        return try daemon.handle(body)
      }
    }
    await #expect(throws: PastedImage.Failure.cancelled) { try await box.task!.value }
    let parts = daemon.requests.filter { if case .writePastedImagePart = $0 { true } else { false } }
    #expect(parts.count == 1)
    #expect(daemon.requests.last == .deletePastedImageUpload(.init(upload: "u1")))
    #expect(!daemon.requests.contains { if case .savePastedImage = $0 { true } else { false } })
  }

  @Test func aDaemonThatPredatesPartsGetsTheImageInOneFrame() async throws {
    let daemon = Daemon()
    daemon.refuseCreate = DaemonError(code: "unreadable_request", message: "unreadable")
    let data = Data([1, 2, 3])
    _ = try await PastedImage.save(data, session: "s1") { body throws(RequestError) in try daemon.handle(body) }
    #expect(daemon.requests.last == .savePastedImage(.init(session: "s1", data: data.base64EncodedString())))
  }

  @Test func aRefusedPartFailsWithTheRefusal() async {
    let daemon = Daemon()
    daemon.refusePart = DaemonError(code: "upload_unavailable", message: "gone")
    await #expect(throws: PastedImage.Failure.request(.daemon(daemon.refusePart!))) {
      try await PastedImage.save(Data([1]), session: "s1") { body throws(RequestError) in try daemon.handle(body) }
    }
  }

  @Test func anImageOverTheLimitIsNotSent() async {
    let daemon = Daemon()
    await #expect(throws: PastedImage.Failure.tooLarge) {
      try await PastedImage.save(Data(count: PastedImage.maxBytes + 1), session: "s1") { body throws(RequestError) in
        try daemon.handle(body)
      }
    }
    #expect(daemon.requests.isEmpty)
  }

  @Test func thePathIsQuotedOnlyWhenItHoldsWhitespace() {
    #expect(PastedImage.pasteText(path: "/tmp/a.png") == "/tmp/a.png")
    #expect(PastedImage.pasteText(path: "/tmp/my shot's.png") == "'/tmp/my shot'\\''s.png'")
  }

  @Test func formatsAreJudgedBySignature() {
    #expect(PastedImage.format(of: Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0])) == .png)
    #expect(PastedImage.format(of: Data([0xFF, 0xD8, 0xFF, 0xE0])) == .jpeg)
    #expect(PastedImage.format(of: Data("GIF89a..".utf8)) == .gif)
    #expect(PastedImage.format(of: Data("RIFF\0\0\0\0WEBPVP8 ".utf8)) == .webp)
    #expect(PastedImage.format(of: Data("ftypheic".utf8)) == nil)
  }
}

@MainActor
@Suite struct SessionComposerTests {
  @Test func aSentDraftIsClearedAndARefusedOneKeptWithItsRefusal() async {
    let composer = SessionComposer(session: "s1")
    composer.draft = "  "
    #expect(!composer.canSend)
    composer.draft = "Fix the tests"
    var sent: [ControlInput.RequestBody] = []
    await composer.send(
      request: { body throws(RequestError) in
        sent.append(body)
        return .ack(.init(id: "r"))
      }, failed: { _ in })
    #expect(sent == [.sendMessage(.init(session: "s1", segments: [.text(.init(text: "Fix the tests"))]))])
    #expect(composer.draft.isEmpty)

    composer.draft = "Again"
    let refusal = DaemonError(code: "session_waiting_for_user", params: ["session": "s1"], message: "waiting")
    await composer.send(request: { _ throws(RequestError) in throw .daemon(refusal) }, failed: { _ in })
    #expect(composer.draft == "Again")
    #expect(composer.refusal == refusal)
  }

  @Test func noticesAboutTheSessionsMessagesStayUntilWithdrawn() {
    let composer = SessionComposer(session: "s1")
    composer.noticed(.init(session: "s1", code: "message_not_sent", params: [:], message: "Not sent"))
    composer.noticed(.init(session: "s1", code: "message_not_sent", params: [:], message: "Not sent again"))
    #expect(composer.notices.map(\.message) == ["Not sent again"])
    composer.withdrawn(code: "message_not_sent")
    #expect(composer.notices.isEmpty)
  }
}
