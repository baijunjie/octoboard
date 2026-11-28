import Foundation
import Observation
import OctoboardProtocol

/// Why a download did not produce a file, so it can be worded ("Download and open" in `docs/product/file-viewer.md`):
/// every case but `cancelled` raises an alert titled that the file could not be downloaded.
public enum FileDownloadFailure: Error, Equatable, Sendable {
  /// Given up on request, by Cancel, by moving the viewer or closing it: nothing is wrong and nothing is said.
  case cancelled
  /// The file changed while it was copied, or the parts that arrived did not make up its size.
  case sourceChanged
  /// The daemon refused a part.
  case daemon(DaemonError)
  /// The connection dropped on the way, or there was none.
  case connectionLost
  /// A part could not be read.
  case unreadable
  /// The copy could not be written on this device; `message` is what the system said, `cause` what it asks for.
  case storage(message: String, cause: StorageCause)
}

/// Why writing a copy on this device failed, as the desktop reads it off the system's error to choose the remedy
/// (`environmentRecovery` in `packages/ui/src/errors/errorRecovery.ts`): the disk is full, access was denied, or
/// something unexpected.
public enum StorageCause: Equatable, Sendable {
  case diskSpace
  case access
  case other

  /// The cause `error` names, its underlying errors included.
  public init(_ error: any Error) {
    var current: NSError? = error as NSError
    var seen = 0
    while let error = current, seen < 8 {
      if let cause = Self.cause(of: error) {
        self = cause
        return
      }
      current = error.userInfo[NSUnderlyingErrorKey] as? NSError
      seen += 1
    }
    self = .other
  }

  private static func cause(of error: NSError) -> StorageCause? {
    switch (error.domain, error.code) {
    case (NSPOSIXErrorDomain, 28), (NSPOSIXErrorDomain, 69): .diskSpace
    case (NSPOSIXErrorDomain, 13), (NSPOSIXErrorDomain, 1), (NSPOSIXErrorDomain, 30): .access
    case (NSCocoaErrorDomain, NSFileWriteOutOfSpaceError): .diskSpace
    case (NSCocoaErrorDomain, NSFileWriteNoPermissionError), (NSCocoaErrorDomain, NSFileWriteVolumeReadOnlyError):
      .access
    default: nil
    }
  }
}

/// What the alert of a download that failed says, as the desktop's `raiseDownloadFailure` words it
/// (`packages/ui/src/viewer/download/downloadFailure.tsx`): the failure's sentence, as a shared key or the daemon's own
/// message, the remedy's shared key when it has one, and the system's own text for Error details.
public struct DownloadFailureMessage: Equatable, Sendable {
  public enum Sentence: Equatable, Sendable {
    case key(String)
    case daemon(DaemonError)
  }

  public var sentence: Sentence
  public var remedy: String?
  public var details: String?

  /// Nil for a download given up on request, which says nothing.
  public init?(_ failure: FileDownloadFailure) {
    switch failure {
    case .cancelled:
      return nil
    case .sourceChanged:
      self.init(sentence: .key("viewer.error.sourceChanged"), remedy: "error.recovery.fileChanging")
    case .connectionLost:
      self.init(sentence: .key("viewer.disconnected"), remedy: "error.recovery.connection")
    case .unreadable:
      self.init(sentence: .key("error.unexpectedReply"))
    case .daemon(let error):
      self.init(sentence: .daemon(error), remedy: Self.remedy(of: error))
    case .storage(let message, .diskSpace):
      self.init(sentence: .key("error.systemFailure.diskSpace"), remedy: "error.recovery.diskSpace", details: message)
    case .storage(let message, .access):
      self.init(sentence: .key("error.systemFailure.access"), remedy: "error.recovery.access", details: message)
    case .storage(let message, .other):
      self.init(sentence: .key("error.unexpected.summary"), details: message)
    }
  }

  public init(sentence: Sentence, remedy: String? = nil, details: String? = nil) {
    self.sentence = sentence
    self.remedy = remedy
    self.details = details
  }

  /// The remedy of a daemon's refusal of a part: its code's own, but none for a path outside what may be read, and a
  /// file gone from the project (`root` is `project`, or absent) is found again in its files, one gone from anywhere
  /// else on the host (`temporary`, `host` or a place this version does not know) nowhere (`pathLinkRecovery`).
  static func remedy(of error: DaemonError) -> String? {
    switch error.code {
    case "file_not_found": (error.params["root"] ?? "project") == "project" ? "error.recovery.hostPathGone" : nil
    case "permission_denied": "error.recovery.readAccess"
    case "limit_exceeded": "error.recovery.limit"
    case "unsupported_file_type": "error.recovery.scope"
    case "unknown_project": "error.recovery.refresh"
    default: nil
    }
  }
}

/// A live file of the daemon's machine copied to a temporary file on this device in parts
/// (`apps/daemon/PROTOCOL.md`, "File range part"), for Save to Files and Share of a file the viewer did not read whole.
/// As the desktop's download does (`packages/ui/src/viewer/download/downloadFile.ts`): a first request for no bytes
/// gives the file's size and version, then each part, pinned to that version so a file that changes mid-copy ends the
/// copy instead of becoming a file of two versions, is written before the next is asked for. A failure or a cancel
/// removes what had arrived. One copy runs at a time.
@MainActor
@Observable
public final class FileDownload {
  /// The slot the parts go in: the lane counts them, and a newer download supersedes an older.
  public nonisolated static let slot = "download"
  /// The most bytes a part asks for, which is what the daemon answers at most.
  public nonisolated static let partBytes = 1024 * 1024

  /// Whether a copy is running; false right after `cancel()`, though the part on its way is still waited out.
  public private(set) var isRunning = false
  /// How much has arrived of the file's size; nil until the first part has.
  public private(set) var progress: BrowseProgress?

  @ObservationIgnored private let client: DeviceClient
  @ObservationIgnored private let file: ControlInput.RangeFile
  @ObservationIgnored private let name: String
  @ObservationIgnored private let directory: URL
  @ObservationIgnored private var generation = 0

  /// `name` is what the copy is called; it is written in a folder of its own under `directory`.
  public init(
    client: DeviceClient, file: ControlInput.RangeFile, name: String,
    directory: URL = FileManager.default.temporaryDirectory
  ) {
    self.client = client
    self.file = file
    self.name = name
    self.directory = directory
  }

  /// The live file a viewer shows, by the project's address, or by the terminal's path for a file a path link opened
  /// outside the project; nil for one read from the index, a branch or a commit, which a range read does not reach.
  public static func rangeFile(
    project: String, worktree: String?, path: String, from: ControlInput.ReadFrom?, linkedPath: String? = nil
  ) -> ControlInput.RangeFile? {
    if let linkedPath { return .pathLink(.init(project: project.isEmpty ? nil : project, path: linkedPath)) }
    switch from {
    case nil, .live?: return .project(.init(project: project, worktree: worktree, path: path))
    default: return nil
    }
  }

  /// Copies the file and returns the temporary file; the caller removes it (`FileDownload.discard`) once it is saved
  /// or shared.
  public func start() async throws(FileDownloadFailure) -> URL {
    generation += 1
    let mine = generation
    isRunning = true
    progress = nil
    defer {
      if generation == mine {
        isRunning = false
        progress = nil
      }
    }
    let folder = directory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    let url = folder.appending(path: name, directoryHint: .notDirectory)
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      guard FileManager.default.createFile(atPath: url.path, contents: nil) else {
        throw FileDownloadFailure.storage(message: url.path, cause: .other)
      }
      let handle = try FileHandle(forWritingTo: url)
      defer { try? handle.close() }
      let first = try await part(offset: 0, length: 0, version: nil, ofRun: mine)
      var received = 0
      while received < first.size {
        let reply = try await part(
          offset: received, length: Self.partBytes, version: first.version, ofRun: mine)
        guard let bytes = Data(base64Encoded: reply.data) else { throw FileDownloadFailure.unreadable }
        // An empty part before the size is reached means the file shrank under the copy.
        if bytes.isEmpty { throw FileDownloadFailure.sourceChanged }
        try handle.write(contentsOf: bytes)
        received += bytes.count
        if generation == mine { progress = BrowseProgress(received: received, total: first.size) }
      }
      guard received == first.size else { throw FileDownloadFailure.sourceChanged }
      return url
    } catch {
      Self.discard(url)
      throw error as? FileDownloadFailure ?? .storage(message: error.localizedDescription, cause: StorageCause(error))
    }
  }

  /// Ends the copy and removes what had arrived: idle at once, the part still on its way waited out in the background.
  public func cancel() {
    generation += 1
    isRunning = false
    progress = nil
  }

  /// Removes a copy `start()` returned, with the folder it was written in.
  public nonisolated static func discard(_ url: URL) {
    try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
  }

  private func part(offset: Int, length: Int, version: String?, ofRun run: Int) async throws(FileDownloadFailure)
    -> ControlOutput.Event.FileRange
  {
    if generation != run { throw .cancelled }
    let event: ControlOutput.Event
    do throws(BrowseError) {
      event = try await client.browse(
        .readFileRange(.init(file: file, offset: offset, length: length, version: version)), slot: Self.slot)
    } catch .superseded {
      throw .cancelled
    } catch .request(.daemon(let refusal)) where refusal.code == "source_changed" {
      throw .sourceChanged
    } catch .request(.daemon(let refusal)) {
      throw .daemon(refusal)
    } catch .request {
      throw .connectionLost
    } catch {
      throw .unreadable
    }
    if generation != run { throw .cancelled }
    guard case .fileRange(let reply) = event, reply.offset == offset else { throw .unreadable }
    return reply
  }
}
