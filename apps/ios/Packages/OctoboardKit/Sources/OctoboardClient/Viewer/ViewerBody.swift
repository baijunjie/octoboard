import Foundation
import OctoboardProtocol

/// What a file read delivers, classified for display (`packages/ui/src/viewer/content.ts`, `ViewerBody`): text shown as
/// code, an image the daemon recognised, any other binary file, or a file the daemon would not read for its size.
public enum ViewerBody: Equatable, Sendable {
  /// `isImageText` marks an SVG, which arrives as text: drawn as its image, its source a choice away (`SourceChoice`).
  case text(String, size: Int, isImageText: Bool)
  case image(mediaType: String, data: Data, size: Int)
  case binary(data: Data, size: Int)
  /// A live file past what one read delivers, never read; `size` is what the daemon said of it, when it did.
  case tooLarge(size: Int?)

  /// Classifies the body the daemon read for `path` (a wire path). A kind of a newer daemon is not text, so it reads as
  /// binary; an image type the daemon did not name, or bytes that are not base64, read as binary too.
  public init(path: String, content: ControlOutput.FileContent) {
    guard content.kind == .text else {
      let data = Data(base64Encoded: content.data ?? "") ?? Data()
      if let type = content.mediaType, type.hasPrefix("image/"), !data.isEmpty {
        self = .image(mediaType: type, data: data, size: content.size)
      } else {
        self = .binary(data: data, size: content.size)
      }
      return
    }
    self = .text(content.text ?? "", size: content.size, isImageText: Self.isSVGName(path))
  }

  /// The body's size in bytes where it is known.
  public var size: Int? {
    switch self {
    case .text(_, let size, _), .image(_, _, let size), .binary(_, let size): size
    case .tooLarge(let size): size
    }
  }

  /// The file's bytes, for saving and sharing it; nil for a file that was never read.
  public var bytes: Data? {
    switch self {
    case .text(let text, _, _): Data(text.utf8)
    case .image(_, let data, _), .binary(let data, _): data
    case .tooLarge: nil
    }
  }

  /// Whether `bytes` are the whole file: false for a file never read, and for one whose body came without all of its
  /// bytes, which is saved and shared by copying the live file in parts (`FileDownload`) instead.
  public var holdsWholeFile: Bool {
    guard let bytes, let size else { return false }
    return bytes.count == size
  }

  /// Whether a file of this name is Markdown, by its extension.
  public static func isMarkdownName(_ path: String) -> Bool {
    let name = path.lowercased()
    return name.hasSuffix(".md") || name.hasSuffix(".markdown")
  }

  /// Whether a file of this name is an SVG, by its extension.
  public static func isSVGName(_ path: String) -> Bool {
    path.lowercased().hasSuffix(".svg")
  }

  /// What the screen says about how the content is drawn, as marks the person can open. `imageFailed` says an SVG's
  /// image could not be drawn, so its text is shown instead.
  public func notes(highlightLimit: Int, imageFailed: Bool = false) -> [ViewerNote] {
    guard case .text(_, let size, let isImageText) = self else { return [] }
    var notes: [ViewerNote] = []
    if isImageText && imageFailed { notes.append(.imageAsText) }
    if size > highlightLimit { notes.append(.plainBecauseLarge) }
    return notes
  }
}

/// A note about the content on screen: how it is drawn and why.
public enum ViewerNote: Equatable, Sendable {
  /// Shown without syntax highlighting because the file is large.
  case plainBecauseLarge
  /// An SVG whose image could not be drawn, shown as its text.
  case imageAsText

  /// The shared catalog key of the sentence saying it.
  public var messageKey: String {
    switch self {
    case .plainBecauseLarge: "viewer.plain.large"
    case .imageAsText: "viewer.image.asText"
    }
  }
}

/// The choice between a whole file's rendered view and its source: a Markdown file's document, an SVG's image ("An SVG
/// as an image or as its source" in `docs/product/file-viewer.md`). Each kind's choice is remembered apart.
public enum SourceChoice {
  /// Whether the rendered view is shown: as the person chose for this file (`sourceChosen`), else the source for a file
  /// opened at a line, else as last chosen for any file of the kind (`sourceRemembered`).
  public static func showsRendered(sourceChosen: Bool?, openedAtLine: Bool, sourceRemembered: Bool) -> Bool {
    !(sourceChosen ?? (openedAtLine || sourceRemembered))
  }
}
