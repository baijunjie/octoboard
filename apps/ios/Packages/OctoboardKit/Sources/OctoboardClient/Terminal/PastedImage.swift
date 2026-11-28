import Foundation
import OctoboardProtocol

/// An image pasted or picked for a session (`docs/product/pasting-images.md`): saved as a file where the daemon runs,
/// whose path is then pasted into the session's terminal, which every agent reads as an attached image. A phone's link
/// may not carry a whole image within the daemon's 45 seconds of silence, so the image goes up in parts
/// ("Uploading a pasted image in parts" in `apps/daemon/PROTOCOL.md`), and in one frame to a daemon that predates
/// them.
public enum PastedImage {
  /// The largest image the daemon saves.
  public static let maxBytes = 10 * 1024 * 1024
  /// The size of each part: well within the 45 seconds of silence on a slow uplink (about 11 seconds at 256 kbit/s).
  public static let partBytes = 256 * 1024

  /// The formats the daemon saves as they are; any other is converted to PNG first.
  public enum Format: String, Sendable {
    case png, jpeg, gif, webp
  }

  /// The format `data` is in, judged by its signature as the daemon judges it; nil for any other.
  public static func format(of data: Data) -> Format? {
    let bytes = [UInt8](data.prefix(12))
    if bytes.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return .png }
    if bytes.starts(with: [0xFF, 0xD8, 0xFF]) { return .jpeg }
    if bytes.starts(with: Array("GIF87a".utf8)) || bytes.starts(with: Array("GIF89a".utf8)) { return .gif }
    if bytes.count >= 12, bytes.starts(with: Array("RIFF".utf8)), Array(bytes[8..<12]) == Array("WEBP".utf8) {
      return .webp
    }
    return nil
  }

  /// Whether `session`'s terminal takes a pasted image: only where its agent's provider takes images
  /// ("Only an agent that takes images" in `docs/product/pasting-images.md`), as the composer judges it; for any other
  /// (or a provider the daemon does not serve) the terminal pastes as a shell terminal's does.
  @MainActor public static func isTaken(by session: ControlOutput.Session, in store: DeviceStore) -> Bool {
    ComposerCapabilities.of(session, in: store).takesImages
  }

  /// The text pasted in the image's place: the path bare, or in single quotes as a POSIX shell quotes it when it
  /// holds whitespace, since an agent does not read an unquoted path with a space as an image.
  public static func pasteText(path: String) -> String {
    guard path.contains(where: \.isWhitespace) else { return path }
    return "'" + path.replacingOccurrences(of: "'", with: "'\\''") + "'"
  }

  /// Why an image was not saved before reaching the daemon.
  public enum Failure: Error, Equatable, Sendable {
    /// Larger than `maxBytes`.
    case tooLarge
    /// The daemon refused it, or the connection dropped.
    case request(RequestError)
    /// The task saving it was cancelled; the upload was discarded.
    case cancelled
  }

  /// Saves `data` (already in one of the four formats) for `session` and returns the saved file's path: in parts, or
  /// in one frame when the daemon predates parts. `request` sends one request and waits for its reply; `progress` is
  /// told the bytes the daemon has taken after each part. A cancelled task stops before its next part, discarding the
  /// upload.
  @MainActor public static func save(
    _ data: Data, session: String,
    request: (ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event,
    progress: (Int) -> Void = { _ in }
  ) async throws(Failure) -> String {
    guard data.count <= maxBytes else { throw .tooLarge }
    let upload: String
    switch await attempt({ () async throws(RequestError) in
      try await request(.createPastedImageUpload(.init(session: session, size: data.count)))
    }) {
    case .success(.pastedImageUploadCreated(let reply)):
      upload = reply.upload
    case .failure(.daemon(let error)) where error.code == "unreadable_request":
      let reply = await attempt({ () async throws(RequestError) in
        try await request(.savePastedImage(.init(session: session, data: data.base64EncodedString())))
      })
      return try path(reply)
    case .failure(let error):
      throw .request(error)
    case .success:
      throw .request(.connectionLost)
    }
    var offset = 0
    while offset < data.count {
      if Task.isCancelled {
        _ = await attempt({ () async throws(RequestError) in
          try await request(.deletePastedImageUpload(.init(upload: upload)))
        })
        throw .cancelled
      }
      let end = min(offset + partBytes, data.count)
      let part = data[data.startIndex + offset..<data.startIndex + end]
      let reply = await attempt({ () async throws(RequestError) in
        try await request(
          .writePastedImagePart(.init(upload: upload, offset: offset, data: part.base64EncodedString())))
      })
      if case .failure(let error) = reply {
        // A refusal has dropped the upload already; any other failure leaves it to the daemon's 60 seconds.
        if case .daemon = error {
        } else {
          _ = await attempt({ () async throws(RequestError) in
            try await request(.deletePastedImageUpload(.init(upload: upload)))
          })
        }
        throw .request(error)
      }
      offset = end
      progress(offset)
    }
    return try path(
      await attempt({ () async throws(RequestError) in
        try await request(.savePastedImage(.init(session: session, upload: upload)))
      }))
  }

  @MainActor private static func attempt(
    _ body: () async throws(RequestError) -> ControlOutput.Event
  ) async -> Result<ControlOutput.Event, RequestError> {
    do {
      return .success(try await body())
    } catch {
      return .failure(error)
    }
  }

  private static func path(_ reply: Result<ControlOutput.Event, RequestError>) throws(Failure) -> String {
    switch reply {
    case .success(.pastedImageSaved(let saved)): return saved.path
    case .success: throw .request(.connectionLost)
    case .failure(let error): throw .request(error)
    }
  }
}
