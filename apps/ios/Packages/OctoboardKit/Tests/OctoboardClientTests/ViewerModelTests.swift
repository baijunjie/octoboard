import Foundation
import OctoboardProtocol
import OctoboardTransport
import Synchronization
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// The versions the parts of a range read were pinned to, as a scripted daemon saw them.
private final class Versions: Sendable {
  let list = Mutex<[String?]>([])
}

/// `FileViewerModel` against a scripted daemon.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ViewerModelTests {
  private func connectedClient(_ onBrowse: @escaping @Sendable (ControlInput.BrowseRequest, ScriptedConnection) -> Void)
    async -> (DeviceClient, ScriptedLink)
  {
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot())
      connection.setOnBrowse(onBrowse)
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    await eventually { client.state == .connected }
    return (client, link)
  }

  private func model(_ client: DeviceClient, path: String = "a.txt") -> FileViewerModel {
    FileViewerModel(client: client, project: "p", worktree: nil, path: path, from: nil)
  }

  @Test func aFileIsReadAndShown() async {
    let (client, _) = await connectedClient { request, connection in
      #expect(request.slot?.hasPrefix("viewer:") == true)
      connection.deliver(F.projectFile(id: request.id, project: "p", path: "a.txt", text: "hello"))
    }
    let model = model(client)
    #expect(model.content == .loading)
    await model.load(askedByPerson: true)
    #expect(model.content == .file(.text("hello", size: 5, isImageText: false), version: "v-5"))
    #expect(model.progress == nil)
  }

  @Test func aReadThatFindsTheVersionUnchangedLeavesWhatIsShown() async {
    let text = Mutex("one")
    let (client, _) = await connectedClient { request, connection in
      connection.deliver(F.projectFile(id: request.id, project: "p", path: "a.txt", text: text.withLock { $0 }))
    }
    let model = model(client)
    await model.load()
    await model.load()
    #expect(model.body == .text("one", size: 3, isImageText: false))
    text.withLock { $0 = "three" }
    await model.load()
    #expect(model.body == .text("three", size: 5, isImageText: false))
  }

  @Test func aLargeFileIsReadInPartsAndShownWhole() async {
    let text = String(repeating: "0123456789", count: 60_000)
    let (client, _) = await connectedClient { request, connection in
      let partBytes = DeviceClient.replyPartBytes
      let reply = F.projectFile(id: "r", project: "p", path: "a.txt", text: text)
      switch request.body {
      case .readProjectFile:
        connection.deliver(F.replyPart(id: request.id, handle: "h", of: reply, offset: 0, partBytes: partBytes))
      case .readReplyPart(let part):
        connection.deliver(
          F.replyPart(id: request.id, handle: part.reply, of: reply, offset: part.offset, partBytes: partBytes))
      default: break
      }
    }
    let model = model(client)
    await model.load()
    #expect(model.body == .text(text, size: text.utf8.count, isImageText: false))
    #expect(model.progress == nil)
  }

  @Test func aFileOverTheDaemonsBudgetIsTooLarge() async {
    let (client, _) = await connectedClient { request, connection in
      connection.deliver(
        F.error(
          id: request.id, code: "limit_exceeded", message: "m",
          params: ["limit": "file_bytes", "max": "4194304", "size": "9000000"]))
    }
    let model = model(client)
    await model.load()
    #expect(model.body == .tooLarge(size: 9_000_000))
  }

  /// A daemon that refuses a whole read of `content` for its size and serves it by `read_file_range`, recording the
  /// versions the parts were pinned to.
  private func largeFileClient(_ content: [UInt8], size reported: Int? = nil, versions: Versions) async
    -> DeviceClient
  {
    let (client, _) = await connectedClient { request, connection in
      switch request.body {
      case .readFileRange(let read):
        versions.list.withLock { $0.append(read.version) }
        let end = min(content.count, read.offset + read.length)
        let slice = read.offset < content.count ? Array(content[read.offset..<end]) : []
        connection.deliver(
          F.frame([
            "type": "file_range", "id": request.id ?? "", "offset": read.offset, "size": reported ?? content.count,
            "version": "v1", "data": Data(slice).base64EncodedString(),
          ]))
      default:
        connection.deliver(
          F.error(
            id: request.id, code: "limit_exceeded", message: "m",
            params: ["limit": "file_bytes", "max": "4194304", "size": String(reported ?? content.count)]))
      }
    }
    return client
  }

  @Test func aLiveImagePastTheBudgetIsReadInPartsAndShown() async {
    let content = (0..<(FileDownload.partBytes * 2 + 10)).map { UInt8($0 % 251) }
    let versions = Versions()
    let client = await largeFileClient(content, versions: versions)
    let model = model(client, path: "shots/Screen.PNG")
    await model.load()
    #expect(
      model.content == .file(.image(mediaType: "image/png", data: Data(content), size: content.count), version: "v1"))
    #expect(model.progress == nil)
    // Every part after the first is pinned to the version the first saw.
    #expect(versions.list.withLock { $0 } == [nil, "v1", "v1"])
  }

  @Test func aLargeFileThatIsNoImageOrPastTheImageLimitStaysTooLarge() async {
    let versions = Versions()
    let text = await largeFileClient([1, 2, 3], size: 9_000_000, versions: versions)
    let notImage = model(text, path: "a.log")
    await notImage.load()
    #expect(notImage.body == .tooLarge(size: 9_000_000))

    let huge = await largeFileClient([1, 2, 3], size: LargeImage.maxBytes + 1, versions: versions)
    let tooBig = model(huge, path: "a.png")
    await tooBig.load()
    #expect(tooBig.body == .tooLarge(size: LargeImage.maxBytes + 1))
    #expect(versions.list.withLock { $0 }.isEmpty)
  }

  @Test func anImageThatShrinksUnderTheReadIsAFailure() async {
    // The first part says 3 MiB, but the file ends after one part.
    let versions = Versions()
    let client = await largeFileClient(
      Array(repeating: 7, count: FileDownload.partBytes), size: 3 * FileDownload.partBytes, versions: versions)
    let model = model(client, path: "a.jpg")
    await model.load()
    guard case .failed(.daemon(let error)) = model.content else {
      Issue.record("not a failure: \(model.content)")
      return
    }
    #expect(error.code == "source_changed")
    // Worded as the viewer's own sentence for the file changing, not in English text of the app's.
    #expect(ViewerFailure.daemon(error).summaryKey(path: "a.jpg") == "viewer.error.sourceChanged")
  }

  @Test func onlyAnImagesNameReadsItInParts() {
    let refusal = DaemonError(code: "limit_exceeded", params: ["limit": "file_bytes", "size": "5000000"], message: "")
    #expect(LargeImage(refusal: refusal, name: "a/b.JPEG")?.mediaType == "image/jpeg")
    #expect(LargeImage(refusal: refusal, name: "icon.ico")?.mediaType == "image/x-icon")
    #expect(LargeImage(refusal: refusal, name: "drawing.svg") == nil)
    #expect(LargeImage(refusal: refusal, name: "dir.png/file") == nil)
    #expect(LargeImage(refusal: refusal, name: "png") == nil)
    let other = DaemonError(code: "limit_exceeded", params: ["limit": "reply_bytes"], message: "")
    #expect(LargeImage(refusal: other, name: "a.png") == nil)
    let unknownSize = DaemonError(code: "limit_exceeded", params: ["limit": "file_bytes"], message: "")
    #expect(LargeImage(refusal: unknownSize, name: "a.png") != nil)
  }

  @Test func anImageOfExactly32MiBIsReadInPartsAndOneByteMoreIsNot() {
    func refusal(_ size: Int) -> DaemonError {
      DaemonError(code: "limit_exceeded", params: ["limit": "file_bytes", "size": String(size)], message: "")
    }
    #expect(LargeImage.maxBytes == 32 * 1024 * 1024)
    #expect(LargeImage(refusal: refusal(32 * 1024 * 1024), name: "a.png") != nil)
    #expect(LargeImage(refusal: refusal(32 * 1024 * 1024 + 1), name: "a.png") == nil)
    // Only a read's refusal for the file's size reads by parts; any other refusal of the daemon is the viewer's
    // failure.
    let other = DaemonError(code: "unknown_project", params: ["limit": "file_bytes"], message: "")
    #expect(LargeImage(refusal: other, name: "a.png") == nil)
  }

  @Test func otherLimitsAreFailures() async {
    let (client, _) = await connectedClient { request, connection in
      connection.deliver(
        F.error(id: request.id, code: "limit_exceeded", message: "m", params: ["limit": "reply_bytes", "max": "1"]))
    }
    let model = model(client)
    await model.load()
    guard case .failed(.daemon(let error)) = model.content else {
      Issue.record("not a failure: \(model.content)")
      return
    }
    #expect(error.code == "limit_exceeded")
  }

  @Test func aRefusalReplacesWhatWasShown() async {
    let gone = Mutex(false)
    let (client, _) = await connectedClient { request, connection in
      if gone.withLock({ $0 }) {
        connection.deliver(
          F.error(id: request.id, code: "file_not_found", message: "m", params: ["path": "a.txt"]))
      } else {
        connection.deliver(F.projectFile(id: request.id, project: "p", path: "a.txt", text: "x"))
      }
    }
    let model = model(client)
    await model.load()
    gone.withLock { $0 = true }
    await model.load()
    #expect(
      model.content == .failed(.daemon(DaemonError(code: "file_not_found", params: ["path": "a.txt"], message: "m"))))
  }

  @Test func aReplyForAnotherFileIsNotShown() async {
    let (client, _) = await connectedClient { request, connection in
      connection.deliver(F.projectFile(id: request.id, project: "p", path: "other.txt", text: "x"))
    }
    let model = model(client)
    await model.load()
    #expect(model.content == .failed(.unreadable))
  }

  @Test func aLostConnectionKeepsWhatIsShownAndOtherwiseSaysSo() async {
    let answer = Mutex(true)
    let (client, link) = await connectedClient { request, connection in
      if answer.withLock({ $0 }) {
        connection.deliver(F.projectFile(id: request.id, project: "p", path: "a.txt", text: "x"))
      } else {
        connection.end(nil)
      }
    }
    let shown = model(client)
    await shown.load()
    answer.withLock { $0 = false }
    await shown.load()
    #expect(shown.body == .text("x", size: 1, isImageText: false))
    let empty = model(client, path: "b.txt")
    await empty.load()
    #expect(empty.content == .disconnected)
    _ = link
  }

  /// A daemon that holds every read until `count` are in, answers `request_superseded` to an earlier read in a slot a
  /// later one names, as the daemon does, then answers the rest: the path asked for, as its text.
  private func supersedingClient(answeringAfter count: Int) async -> DeviceClient {
    let held = Mutex<[ControlInput.BrowseRequest]>([])
    let (client, _) = await connectedClient { request, connection in
      let all = held.withLock {
        $0.append(request)
        return $0
      }
      guard all.count == count else { return }
      for (index, request) in all.enumerated() {
        guard let id = request.id else { continue }
        if all[(index + 1)...].contains(where: { $0.slot != nil && $0.slot == request.slot }) {
          connection.deliver(F.error(id: id, code: "request_superseded", message: "Superseded."))
        } else if case .readProjectFile(let read) = request.body {
          connection.deliver(F.projectFile(id: id, project: "p", path: read.path, text: read.path))
        }
      }
    }
    return client
  }

  @Test func viewersLoadingAtOnceEachShowTheirOwnFile() async throws {
    let client = await supersedingClient(answeringAfter: 3)
    let first = model(client, path: "a.txt")
    let second = model(client, path: "b.txt")
    let change = ChangeViewerModel(
      client: client, project: "p", item: FilesFixture.item(try FilesFixture.conflicted("m.md")),
      origin: .worktree(nil))
    async let a: Void = first.load()
    async let b: Void = second.load()
    async let c: Void = change.load()
    _ = await (a, b, c)
    #expect(first.body == .text("a.txt", size: 5, isImageText: false))
    #expect(second.body == .text("b.txt", size: 5, isImageText: false))
    #expect(change.state == .conflict(.text("m.md", size: 4)))
  }

  @Test(arguments: [true, false])
  func showingTheWholeFileReadsTheBodiesOnlyOnce(_ expandOneRunFirst: Bool) async throws {
    typealias X = FilesFixture
    let path = "f.txt"
    let old = X.present(path, source: X.commit("c1", blob: "8a34ce14a"))
    let new = X.present(path, source: X.index("c3f4e5588"))
    let oldText = (1...100).map { "line \($0)" }.joined(separator: "\n") + "\n"
    let newText = (1...100).map { $0 == 30 || $0 == 70 ? "LINE \($0)" : "line \($0)" }.joined(separator: "\n") + "\n"
    let patch = """
      diff --git a/f.txt b/f.txt
      index 8a34ce14a..c3f4e5588 100644
      --- a/f.txt
      +++ b/f.txt
      @@ -27,7 +27,7 @@ line 26
       line 27
       line 28
       line 29
      -line 30
      +LINE 30
       line 31
       line 32
       line 33
      @@ -67,7 +67,7 @@ line 66
       line 67
       line 68
       line 69
      -line 70
      +LINE 70
       line 71
       line 72
       line 73

      """
    let (client, link) = await connectedClient { request, connection in
      guard let id = request.id else { return }
      let common: F.Fields = ["id": id, "project": "p", "worktree": NSNull(), "group": "staged"]
      switch request.body {
      case .readProjectChange:
        connection.deliver(
          F.frame(
            F.merged(
              common,
              [
                "type": "project_change", "head": "c1", "old": old, "new": new, "patch": X.textFile(patch),
              ])))
      case .readProjectChangeBodies:
        connection.deliver(
          F.frame(
            F.merged(
              common,
              [
                "type": "project_change_bodies",
                "old": F.merged(old, ["file": X.textFile(oldText)]),
                "new": F.merged(new, ["file": X.textFile(newText)]),
              ])))
      default: break
      }
    }
    defer { client.stop() }
    let connection = try #require(link.current)
    func bodyReads() -> Int {
      connection.browsed.filter { if case .readProjectChangeBodies = $0.body { true } else { false } }.count
    }

    let change = ChangeViewerModel(
      client: client, project: "p", item: X.item(try X.change("staged", old: old, new: new)), origin: .worktree(nil))
    await change.load()
    try #require(change.diff?.hasHidden == true)
    #expect(bodyReads() == 0)

    if expandOneRunFirst {
      await change.reveal(0, .bottom)
      #expect(change.diff?.separators.first?.hidden == 6)
      #expect(bodyReads() == 1)
    }

    await change.expand()
    #expect(change.expansion == .expanded)
    #expect(change.diff?.hasHidden == false)
    #expect(change.diff?.display.sections.first?.hunks.first?.header == "@@ -1,100 +1,100 @@ line 26")
    #expect(bodyReads() == 1)
  }

  @Test func aChangeViewersNewerReadSupersedesItsOlderOne() async throws {
    let client = await supersedingClient(answeringAfter: 2)
    let change = ChangeViewerModel(
      client: client, project: "p", item: FilesFixture.item(try FilesFixture.conflicted("m.md")),
      origin: .worktree(nil))
    async let older: Void = change.load()
    await eventually { client.browseLane.used > 0 }
    async let newer: Void = change.load()
    _ = await (older, newer)
    #expect(change.state == .conflict(.text("m.md", size: 4)))
  }
}
