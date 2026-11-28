import Foundation
import OctoboardProtocol

/// The bytes of a file being attached, read a part at a time so that a large file is never held in memory whole.
public protocol AttachmentSource {
  /// The file's size in bytes.
  var size: Int { get }
  /// Up to `count` bytes from `offset`.
  func read(offset: Int, count: Int) throws -> Data
}

/// A file already in memory: a photo, or an image pasted from the clipboard.
public struct DataAttachmentSource: AttachmentSource {
  public let data: Data

  public init(_ data: Data) {
    self.data = data
  }

  public var size: Int { data.count }

  public func read(offset: Int, count: Int) throws -> Data {
    let start = data.startIndex + offset
    return data[start..<min(start + count, data.endIndex)]
  }
}

/// A file picked from Files, read from where it is. A URL outside the app's sandbox is reached for as long as the
/// source lives.
public final class FileAttachmentSource: AttachmentSource {
  public let url: URL
  public let size: Int
  private let handle: FileHandle
  private let scoped: Bool

  public init(url: URL) throws {
    self.url = url
    scoped = url.startAccessingSecurityScopedResource()
    do {
      let values = try url.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey])
      if values.isDirectory == true { throw CocoaError(.fileReadUnsupportedScheme) }
      size = values.fileSize ?? 0
      handle = try FileHandle(forReadingFrom: url)
    } catch {
      if scoped { url.stopAccessingSecurityScopedResource() }
      throw error
    }
  }

  deinit {
    try? handle.close()
    if scoped { url.stopAccessingSecurityScopedResource() }
  }

  public func read(offset: Int, count: Int) throws -> Data {
    try handle.seek(toOffset: UInt64(offset))
    return try handle.read(upToCount: count) ?? Data()
  }
}

/// How a file attached in the composer reaches the session's agent (`docs/product/attaching-files.md`).
public enum AttachmentRoute: Equatable, Sendable {
  /// Saved as a pasted image and sent in the message's `images`, for the agent to take as an attached image.
  case messageImage
  /// Uploaded as an attachment, its saved path written into the message for the agent to read.
  case file

  /// The most images one message carries (`send_message`'s `images`).
  public static let maxImagesPerMessage = 10

  /// The route of a file: an image the daemon takes as it is goes as an image where the session's agent takes images
  /// (`message_images`), it is within the pasted-image limit and the message has room for it; anything else is
  /// attached where the daemon takes attachments (`snapshot.attachments`). Nil when neither can carry it.
  public static func of(
    imageFormat: PastedImage.Format?, size: Int, takesImages: Bool, imagesHeld: Int,
    limits: ControlOutput.AttachmentLimits?
  ) -> AttachmentRoute? {
    of(
      image: imageFormat != nil && size <= PastedImage.maxBytes, takesImages: takesImages, imagesHeld: imagesHeld,
      limits: limits)
  }

  /// The route of a file already known to be an image the daemon takes as it is, within the pasted-image limit, or
  /// not (`image`), as `of(imageFormat:size:takesImages:imagesHeld:limits:)` gives it.
  public static func of(
    image: Bool, takesImages: Bool, imagesHeld: Int, limits: ControlOutput.AttachmentLimits?
  ) -> AttachmentRoute? {
    if takesImages, image, imagesHeld < maxImagesPerMessage { return .messageImage }
    return limits == nil ? nil : .file
  }
}

/// A file attached to a running session by uploading it to the daemon's host in parts
/// (`create_attachment_upload`, `write_attachment_part`, `save_attachment`), answered with the saved file's path.
public enum AttachmentUpload {
  /// The most each part carries: well within the daemon's 45 seconds of silence on a slow uplink, as a pasted image's
  /// parts are, and never more than the daemon takes.
  public static let preferredPartBytes = PastedImage.partBytes

  /// Why a file was not attached.
  public enum Failure: Error, Equatable, Sendable {
    /// The file has no bytes.
    case empty
    /// Larger than the daemon takes (`limit` bytes).
    case tooLarge(limit: Int)
    /// Its bytes could not be read.
    case unreadable
    /// The person cancelled it.
    case cancelled
    /// The daemon refused it, or the connection dropped.
    case request(RequestError)
  }

  /// The size of each part for `limits`.
  public static func partBytes(_ limits: ControlOutput.AttachmentLimits) -> Int {
    max(1, min(preferredPartBytes, limits.maxPartBytes))
  }

  /// Uploads `source`, called `name`, for `session` and returns the saved file's path, as the daemon's host spells it.
  /// `progress` is told the bytes the daemon has taken after each part. A cancelled task stops before its next part;
  /// the upload is then discarded, as it is, best effort, after any failure.
  @MainActor public static func save(
    _ source: any AttachmentSource, name: String, session: String, limits: ControlOutput.AttachmentLimits,
    request: (ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event,
    progress: (Int) -> Void = { _ in }
  ) async throws(Failure) -> String {
    let size = source.size
    guard size > 0 else { throw .empty }
    guard size <= limits.maxBytes else { throw .tooLarge(limit: limits.maxBytes) }
    guard !Task.isCancelled else { throw .cancelled }
    let upload: String
    do throws(RequestError) {
      let reply = try await request(.createAttachmentUpload(.init(session: session, name: name, size: size)))
      guard case .attachmentUploadCreated(let created) = reply else { throw RequestError.connectionLost }
      upload = created.upload
    } catch {
      throw .request(error)
    }
    func discard() async {
      _ = try? await request(.deleteAttachmentUpload(.init(upload: upload)))
    }
    let partBytes = partBytes(limits)
    progress(0)
    var offset = 0
    while offset < size {
      if Task.isCancelled {
        await discard()
        throw .cancelled
      }
      let part: Data
      do {
        part = try source.read(offset: offset, count: min(partBytes, size - offset))
      } catch {
        await discard()
        throw .unreadable
      }
      guard !part.isEmpty else {
        // The file is shorter than it said it was.
        await discard()
        throw .unreadable
      }
      do {
        _ = try await request(
          .writeAttachmentPart(.init(upload: upload, offset: offset, data: part.base64EncodedString())))
      } catch {
        await discard()
        throw .request(error)
      }
      offset += part.count
      progress(offset)
    }
    if Task.isCancelled {
      await discard()
      throw .cancelled
    }
    do throws(RequestError) {
      let reply = try await request(.saveAttachment(.init(session: session, upload: upload)))
      guard case .attachmentSaved(let saved) = reply else { throw RequestError.connectionLost }
      return saved.path
    } catch {
      await discard()
      throw .request(error)
    }
  }
}
