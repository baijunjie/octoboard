import Foundation
import OctoboardProtocol
import OctoboardTransport
import Synchronization
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private struct Asked: Equatable {
  var offset: Int
  var length: Int
  var version: String?
  var slot: String?
}

private final class AskedLog: Sendable {
  private let list = Mutex<[Asked]>([])
  private let held = Mutex<[@Sendable () -> Void]>([])
  var all: [Asked] { list.withLock { $0 } }

  /// How many replies are being kept back.
  var heldCount: Int { held.withLock { $0.count } }

  /// Keeps a reply back until `releaseHeld`, so that a copy stays under way while a test acts.
  func hold(_ delivery: @escaping @Sendable () -> Void) { held.withLock { $0.append(delivery) } }

  func releaseHeld() {
    let deliveries = held.withLock { held -> [@Sendable () -> Void] in
      defer { held = [] }
      return held
    }
    for delivery in deliveries { delivery() }
  }

  func add(_ asked: Asked) -> Int {
    list.withLock {
      $0.append(asked)
      return $0.count
    }
  }
}

/// `FileDownload` against a scripted daemon serving a file by `read_file_range`.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ViewerDownloadTests {
  private let directory = FileManager.default.temporaryDirectory.appending(
    path: "download-tests-\(UUID().uuidString)", directoryHint: .isDirectory)
  private let file = ControlInput.RangeFile.project(.init(project: "p", path: "logs/huge.log"))

  private func rangeReply(id: String?, offset: Int, bytes: [UInt8], size: Int, version: String) -> String {
    var fields: F.Fields = [
      "type": "file_range", "offset": offset, "size": size, "version": version,
      "data": Data(bytes).base64EncodedString(),
    ]
    if let id { fields["id"] = id }
    return F.frame(fields)
  }

  /// A download of `content` from a daemon that answers each range request with `answer`, given how it was asked. With
  /// `holdingFrom`, the daemon keeps back its answers from that request on (counting from 1) until `releaseHeld`.
  private func download(
    _ content: [UInt8], holdingFrom: Int? = nil,
    answer: (@Sendable (Asked, Int) -> String?)? = nil
  ) async -> (FileDownload, AskedLog) {
    let asked = AskedLog()
    let reply = { @Sendable (request: ControlInput.BrowseRequest, connection: ScriptedConnection) in
      guard case .readFileRange(let read) = request.body else { return }
      let this = Asked(offset: read.offset, length: read.length, version: read.version, slot: request.slot)
      let count = asked.add(this)
      let frame: String
      if let custom = answer?(this, count) {
        frame = custom.replacingOccurrences(of: "\"ID\"", with: "\"\(request.id ?? "")\"")
      } else {
        let end = min(content.count, read.offset + min(read.length, FileDownload.partBytes))
        let slice = read.offset < content.count ? Array(content[read.offset..<end]) : []
        frame = F.frame([
          "type": "file_range", "id": request.id ?? "", "offset": read.offset, "size": content.count,
          "version": "v1", "data": Data(slice).base64EncodedString(),
        ])
      }
      if let holdingFrom, count >= holdingFrom {
        asked.hold { connection.deliver(frame) }
      } else {
        connection.deliver(frame)
      }
    }
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(F.snapshot())
      connection.setOnBrowse(reply)
    }
    let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter())
    client.start()
    await eventually { client.state == .connected }
    return (FileDownload(client: client, file: file, name: "huge.log", directory: directory), asked)
  }

  private func bytes(_ count: Int) -> [UInt8] { (0..<count).map { UInt8(truncatingIfNeeded: $0 &* 7) } }

  @Test func thePartsAreJoinedInOrderAndPinnedToTheFirstVersion() async throws {
    let content = bytes(FileDownload.partBytes * 2 + 123)
    let (download, asked) = await download(content)
    let url = try await download.start()
    #expect(try Data(contentsOf: url) == Data(content))
    #expect(url.lastPathComponent == "huge.log")
    let list = asked.all
    #expect(list.map(\.offset) == [0, 0, FileDownload.partBytes, FileDownload.partBytes * 2])
    #expect(list.first?.length == 0)
    #expect(list.first?.version == nil)
    #expect(list.dropFirst().allSatisfy { $0.version == "v1" && $0.length == FileDownload.partBytes })
    #expect(list.allSatisfy { $0.slot == "download" })
    #expect(!download.isRunning)
    FileCopies.discard(url, in: directory)
    #expect(!FileManager.default.fileExists(atPath: url.path))
  }

  @Test func anEmptyFileGivesAnEmptyCopy() async throws {
    let (download, _) = await download([])
    let url = try await download.start()
    #expect(try Data(contentsOf: url).isEmpty)
    FileCopies.discard(url, in: directory)
  }

  @Test func aFileThatChangedEndsTheCopyAndRemovesWhatArrived() async {
    let (download, _) = await download(bytes(FileDownload.partBytes * 2)) { _, count in
      count == 3
        ? F.frame([
          "type": "error", "id": "ID", "code": "source_changed", "message": "m", "params": ["path": "logs/huge.log"],
        ]) : nil
    }
    do {
      _ = try await download.start()
      Issue.record("The copy should have failed")
    } catch {
      #expect(error == .sourceChanged)
    }
    let left = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    for folder in left {
      #expect((try? FileManager.default.contentsOfDirectory(atPath: directory.appending(path: folder).path)) == [])
    }
  }

  @Test func aShortCopyIsAChangedFile() async {
    let (download, _) = await download(bytes(100)) { this, _ in
      this.length == 0
        ? nil
        : F.frame(["type": "file_range", "id": "ID", "offset": this.offset, "size": 100, "version": "v1", "data": ""])
    }
    do {
      _ = try await download.start()
      Issue.record("The copy should have failed")
    } catch {
      #expect(error == .sourceChanged)
    }
  }

  @Test func otherRefusalsAreTheDaemons() async {
    let (download, _) = await download(bytes(10)) { _, _ in
      F.frame([
        "type": "error", "id": "ID", "code": "file_not_found", "message": "m", "params": [:] as [String: String],
      ])
    }
    do {
      _ = try await download.start()
      Issue.record("The copy should have failed")
    } catch {
      #expect(error == .daemon(DaemonError(code: "file_not_found", params: [:], message: "m")))
    }
  }

  @Test func cancellingEndsTheCopyAtOnceSaysNothingAndRemovesTheFile() async {
    // The size and the first part are answered; the second part, on its way when the copy is cancelled, is kept back.
    let (download, asked) = await download(bytes(FileDownload.partBytes * 4), holdingFrom: 3)
    let running = Task { @MainActor () -> FileDownloadFailure? in
      do throws(FileDownloadFailure) {
        _ = try await download.start()
        return nil
      } catch {
        return error
      }
    }
    await eventually { download.progress != nil && asked.heldCount == 1 }
    #expect(download.isRunning)
    download.cancel()
    #expect(!download.isRunning)
    #expect(download.progress == nil)
    // The part on its way is waited out, then the copy ends as cancelled.
    asked.releaseHeld()
    #expect(await running.value == .cancelled)
    let left = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    for folder in left {
      #expect((try? FileManager.default.contentsOfDirectory(atPath: directory.appending(path: folder).path)) == [])
    }
  }

  @Test func progressCountsBytesOfTheSize() async {
    let content = bytes(FileDownload.partBytes + 10)
    // The size, then the first part are answered; the second part is kept back.
    let (download, asked) = await download(content, holdingFrom: 3)
    let running = Task { @MainActor in try? await download.start() }
    await eventually { download.progress?.received == FileDownload.partBytes && asked.heldCount == 1 }
    #expect(download.progress?.total == content.count)
    asked.releaseHeld()
    if let url = await running.value { FileCopies.discard(url, in: directory) }
  }

  @Test func onlyALiveFileCanBeCopied() {
    #expect(FileDownload.rangeFile(project: "p", worktree: nil, path: "a", from: nil) != nil)
    #expect(FileDownload.rangeFile(project: "p", worktree: "w", path: "a", from: .live) != nil)
    #expect(FileDownload.rangeFile(project: "p", worktree: nil, path: "a", from: .index) == nil)
  }

  @Test func aBodyMissingBytesIsNotWhole() {
    #expect(ViewerBody.text("abc", size: 3, isImageText: false).holdsWholeFile)
    #expect(!ViewerBody.binary(data: Data(), size: 5).holdsWholeFile)
    #expect(!ViewerBody.tooLarge(size: 9).holdsWholeFile)
  }
}
