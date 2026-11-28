import Foundation
import Observation
import OctoboardProtocol

/// What the file viewer holds of one file: reads it, keeps what it read, and tells a reply that no longer answers what
/// is shown from a current one ("Telling a stale reply from a current one" in `apps/daemon/PROTOCOL.md`).
@MainActor
@Observable
public final class FileViewerModel {
  public enum Content: Equatable, Sendable {
    case loading
    /// `version` identifies what was read (the live file's `version`, the blob of an index or commit read), so a read
    /// that finds it unchanged leaves what is shown as it is.
    case file(ViewerBody, version: String)
    case failed(ViewerFailure)
    /// Nothing has been read yet and the connection is lost; the file is read again once it is back.
    case disconnected
  }

  public let project: String
  /// The worktree, by its id; nil for the one holding the project's directory.
  public let worktree: String?
  /// The wire path, relative to the project's directory.
  public let path: String
  /// Where it is read from; nil reads it live.
  public let from: ControlInput.ReadFrom?
  /// For a file opened from a path link in a terminal with no place in the project (one anywhere else on the host): the
  /// path as the terminal showed it, read with `read_path_link`. `project` is then the terminal's, empty for none.
  public let linkedPath: String?
  public private(set) var content: Content = .loading
  /// How much of the reply has arrived, while a large file is being read for the first time.
  public private(set) var progress: BrowseProgress?
  @ObservationIgnored private let client: DeviceClient
  /// The slot this viewer's reads go in: a newer read of its file supersedes the older.
  @ObservationIgnored let slot = FilesSlot.viewer()
  @ObservationIgnored private var generation = 0

  public init(
    client: DeviceClient, project: String, worktree: String?, path: String, from: ControlInput.ReadFrom?,
    linkedPath: String? = nil
  ) {
    self.client = client
    self.linkedPath = linkedPath
    self.project = project
    self.worktree = worktree
    self.path = path
    self.from = from
  }

  /// The request that reads the file.
  public var request: ControlInput.BrowseBody {
    if let linkedPath {
      return .readPathLink(.init(project: project.isEmpty ? nil : project, path: linkedPath))
    }
    return .readProjectFile(.init(project: project, worktree: worktree, path: path, from: from))
  }

  /// The body being shown, if there is one.
  public var body: ViewerBody? {
    if case .file(let body, _) = content { body } else { nil }
  }

  /// What was read, as `Content.file` names it; nil while nothing has been.
  public var shownVersion: String? {
    if case .file(_, let version) = content { version } else { nil }
  }

  /// Reads the file. What is on screen stays while it is read again, and is replaced only by a different version; a
  /// file with nothing on screen yet shows the download's progress.
  public func load(askedByPerson: Bool = false) async {
    generation += 1
    let mine = generation
    let shown = body != nil
    if !shown {
      content = .loading
      progress = nil
    }
    var report: (@MainActor (BrowseProgress) -> Void)?
    if !shown {
      report = { [weak self] progress in self?.record(progress, ofRead: mine) }
    }
    do throws(BrowseError) {
      let event = try await client.browse(
        request, slot: slot, askedByPerson: askedByPerson ? true : nil, progress: report)
      guard generation == mine else { return }
      progress = nil
      apply(event)
    } catch .superseded {
      return
    } catch {
      guard generation == mine else { return }
      if case .request(.daemon(let refusal)) = error, let image = LargeImage(refusal: refusal, name: path),
        let file = FileDownload.rangeFile(
          project: project, worktree: worktree, path: path, from: from, linkedPath: linkedPath)
      {
        // An image past what a read delivers is read in parts instead, and shown as any other.
        await readLarge(image, file: file, ofRead: mine, report: report)
        return
      }
      progress = nil
      apply(error)
    }
  }

  /// Reads in parts the live image a whole read refused for its size (`LargeImage`), each part pinned to the version
  /// the first saw, and shows it as a smaller image is shown. A file past `LargeImage.maxBytes` by then is too large,
  /// at the size it has; a part's own failure (the file changed, the connection dropped) is shown as a read's.
  private func readLarge(
    _ image: LargeImage, file: ControlInput.RangeFile, ofRead read: Int,
    report: (@MainActor (BrowseProgress) -> Void)?
  ) async {
    var data = Data()
    var size: Int?
    var version: String?
    do throws(BrowseError) {
      repeat {
        let event = try await client.browse(
          .readFileRange(.init(file: file, offset: data.count, length: FileDownload.partBytes, version: version)),
          slot: slot)
        guard generation == read else { return }
        guard case .fileRange(let reply) = event, reply.offset == data.count,
          let bytes = Data(base64Encoded: reply.data)
        else {
          progress = nil
          if body == nil { content = .failed(.unreadable) }
          return
        }
        if size == nil {
          guard reply.size <= LargeImage.maxBytes else {
            progress = nil
            content = .file(.tooLarge(size: reply.size), version: "")
            return
          }
          size = reply.size
          version = reply.version
        }
        // An empty part before the size is reached means the file shrank under the read.
        guard !bytes.isEmpty || data.count >= reply.size else { throw .request(.daemon(image.sourceChanged)) }
        data.append(bytes)
        report?(BrowseProgress(received: data.count, total: reply.size))
      } while data.count < size ?? 0
    } catch .superseded {
      return
    } catch {
      guard generation == read else { return }
      progress = nil
      apply(error)
      return
    }
    progress = nil
    let whole = ViewerBody.image(mediaType: image.mediaType, data: data, size: data.count)
    if case .file(_, let shown) = content, shown == version { return }
    content = .file(whole, version: version ?? "")
  }

  private func record(_ progress: BrowseProgress, ofRead read: Int) {
    if generation == read { self.progress = progress }
  }

  private func apply(_ event: ControlOutput.Event) {
    if let linkedPath {
      guard case .pathLinkFile(let reply) = event, reply.path == linkedPath else {
        if body == nil { content = .failed(.unreadable) }
        return
      }
      if case .file(_, let shown) = content, shown == reply.version { return }
      content = .file(ViewerBody(path: path, content: reply.file), version: reply.version)
      return
    }
    guard case .projectFile(let reply) = event, reply.project == project, reply.worktree == worktree,
      reply.path == path
    else {
      if body == nil { content = .failed(.unreadable) }
      return
    }
    let version = Self.version(of: reply.source)
    if case .file(_, let shown) = content, shown == version { return }
    content = .file(ViewerBody(path: path, content: reply.file), version: version)
  }

  private func apply(_ error: BrowseError) {
    switch error {
    case .request(.daemon(let refusal))
    where refusal.code == "limit_exceeded" && refusal.params["limit"] == "file_bytes":
      content = .file(.tooLarge(size: refusal.params["size"].flatMap { Int($0) }), version: "")
    case .request(.daemon(let refusal)):
      content = .failed(.daemon(refusal))
    case .request(.connectionLost), .request(.notConnected):
      // What is on screen stays until the connection is back.
      if body == nil { content = .disconnected }
    case .unreadableReply:
      if body == nil { content = .failed(.unreadable) }
    case .superseded:
      break
    }
  }

  static func version(of source: ControlOutput.ContentSource) -> String {
    switch source {
    case .live(let live): live.version
    case .index(let index): index.blob
    case .commit(let commit): commit.blob
    case .unrecognized: ""
    }
  }
}

/// A live image a whole read refused for its size, which the viewer reads in parts instead (`readLargeImage` in
/// `packages/ui/src/viewer/largeImage.ts`; "A large image" in `docs/product/file-viewer.md`): one told by its name as
/// an image the viewer draws, past the 4 MiB a read delivers and at most `maxBytes`. Any other file, an SVG (which is
/// text), and a version that is not live keep the read's limit.
public struct LargeImage: Equatable, Sendable {
  /// The largest image read in parts: a phone holds it once encoded and once decoded to draw it.
  public static let maxBytes = 32 * 1024 * 1024
  // `mediaTypes`, the image types told by a name's extension, is generated from the desktop's `content.ts`
  // (`ImageTypes.generated.swift`).

  public var mediaType: String
  /// The refusal for its size.
  var refusal: DaemonError
  /// The wire path read, which a failure of the read names.
  var path: String

  /// Nil unless `refusal` is a read's for a file past the read budget, `name` is an image's and the size the daemon
  /// gave, if any, is within `maxBytes`.
  public init?(refusal: DaemonError, name: String) {
    guard refusal.code == "limit_exceeded", refusal.params["limit"] == "file_bytes",
      let type = Self.mediaType(ofName: name)
    else { return nil }
    if let size = refusal.params["size"].flatMap(Int.init), size > Self.maxBytes { return nil }
    mediaType = type
    self.refusal = refusal
    path = name
  }

  /// The image type `name` names by its extension; nil for any other name.
  public static func mediaType(ofName name: String) -> String? {
    guard let dot = name.lastIndex(of: "."), !name[name.index(after: dot)...].contains("/") else { return nil }
    return mediaTypes[name[name.index(after: dot)...].lowercased()]
  }

  /// What a part's file changing under the read is shown as: the daemon's own failure for it, naming the file, which
  /// the viewer words as it words that failure from a read (`ViewerFailure.summaryKey`, `viewer.error.sourceChanged`).
  var sourceChanged: DaemonError {
    DaemonError(
      code: "source_changed", params: ["path": path], message: "\(path) changed while it was being read.")
  }
}
