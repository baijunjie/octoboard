import Foundation
import OctoboardProtocol

/// A message as the protocol carries it: ordered segments (`MessageSegment`, "The composer queue" in
/// `apps/daemon/PROTOCOL.md`), read back into the composer's draft to edit it, and shown in a queued message's row.
public enum MessageSegments {
  /// A queued message as the composer edits it: its draft, each mention a chip and each image and file an attachment
  /// placed where it stood (`ComposerDraft`), and those attachments, already on the daemon's host.
  public struct Held: Equatable, Sendable {
    public var draft: String
    public var attachments: [ComposerAttachment]
  }

  /// A piece of a queued message as its row shows it: text, a mention by its label, an image or a file by its name.
  public enum Shown: Equatable, Sendable {
    case text(String)
    case mention(ControlInput.MentionKind, label: String)
    case image(name: String)
    case file(name: String)
  }

  /// Whether this build reads every segment of `message`: one holding a segment of a kind it does not know, or a mention
  /// of a kind it does not know, is not edited here, as a save writes the message back from what the editor holds and
  /// would drop that content.
  public static func readsEverySegment(_ message: ControlOutput.QueuedMessage) -> Bool {
    message.segments.allSatisfy { segment in
      switch segment {
      case .text, .image, .file: true
      case .mention(let mention): if case .unrecognized = mention.mention { false } else { true }
      case .unrecognized: false
      }
    }
  }

  /// The content of the queued `message` as the daemon holds it, which it checks a change against
  /// (`QueuedMessageBase`). Nil for a message this build does not read whole (`readsEverySegment`), whose content it
  /// cannot write.
  static func content(of message: ControlOutput.QueuedMessage) -> ControlInput.QueuedMessageBase? {
    content(segments: message.segments, command: message.command)
  }

  /// `segments` and `command`, as the daemon sent them, as the content a request gives back.
  static func content(
    segments: [ControlOutput.MessageSegment], command: Bool
  ) -> ControlInput.QueuedMessageBase? {
    var read: [ControlInput.MessageSegment] = []
    for segment in segments {
      switch segment {
      case .text(let text): read.append(.text(.init(text: text.text)))
      case .mention(let mention):
        let kind = ControlInput.MentionKind(rawValue: mention.mention.rawValue)
        if case .unrecognized = kind { return nil }
        read.append(.mention(.init(mention: kind, label: mention.label, content: mention.content)))
      case .image(let image): read.append(.image(.init(path: image.path)))
      case .file(let file): read.append(.file(.init(path: file.path)))
      case .unrecognized: return nil
      }
    }
    return .init(segments: read, command: command)
  }

  /// The draft that edits the queued `message`: its text, its mentions as chips, and its images and files as attachments
  /// placed where they stood, each named by the last part of its path (`windows` for a host that spells paths with
  /// backslashes). Nil for a message this build does not read whole (`readsEverySegment`).
  public static func editable(_ message: ControlOutput.QueuedMessage, windows: Bool = false) -> Held? {
    guard readsEverySegment(message) else { return nil }
    var attachments: [ComposerAttachment] = []
    func placed(_ path: String, _ route: AttachmentRoute) -> ComposerDraft.Piece {
      let attachment = ComposerAttachment(
        id: UUID(), name: HostPath.basename(path, windows: windows), route: route,
        state: .ready(path: path))
      attachments.append(attachment)
      return .token(.attachment(attachment.id))
    }
    let pieces = message.segments.compactMap { segment -> ComposerDraft.Piece? in
      switch segment {
      case .text(let text): .text(ComposerDraft.plain(text.text))
      case .mention(let mention):
        .token(
          .mention(
            .init(
              kind: ControlInput.MentionKind(rawValue: mention.mention.rawValue), label: mention.label,
              content: mention.content)))
      case .image(let image): placed(image.path, .messageImage)
      case .file(let file): placed(file.path, .file)
      case .unrecognized: nil
      }
    }
    return Held(draft: ComposerDraft.draft(of: pieces), attachments: attachments)
  }

  /// A queued message as its row shows it, in order: its texts, its mentions by their label, its images and files by
  /// their names (`windows` for a host that spells paths with backslashes); a segment of a kind this build does not
  /// know, and a mention of a kind it does not know, are left out, as the desktop leaves them.
  public static func shown(_ message: ControlOutput.QueuedMessage, windows: Bool = false) -> [Shown] {
    message.segments.compactMap { segment in
      switch segment {
      case .text(let text): return .text(text.text)
      case .mention(let mention):
        let kind = ControlInput.MentionKind(rawValue: mention.mention.rawValue)
        if case .unrecognized = kind { return nil }
        return .mention(kind, label: mention.label)
      case .image(let image): return .image(name: HostPath.basename(image.path, windows: windows))
      case .file(let file): return .file(name: HostPath.basename(file.path, windows: windows))
      case .unrecognized: return nil
      }
    }
  }

  /// A queued message as one line, for a row that shows only its start (the desktop's `excerptSegments`): its pieces as
  /// `shown` gives them, each run of whitespace in its text one space, none at either end, and text left empty dropped.
  public static func line(_ message: ControlOutput.QueuedMessage, windows: Bool = false) -> [Shown] {
    var pieces: [Shown] = []
    for piece in shown(message, windows: windows) {
      if case .text(let text) = piece, case .text(let before)? = pieces.last {
        pieces[pieces.count - 1] = .text(before + text)
      } else {
        pieces.append(piece)
      }
    }
    var line = pieces.map { piece -> Shown in
      guard case .text(let text) = piece else { return piece }
      return .text(text.replacing(/\s+/, with: " "))
    }
    if case .text(let first)? = line.first { line[0] = .text(String(first.drop { $0 == " " })) }
    if case .text(let last)? = line.last {
      line[line.count - 1] = .text(String(last.reversed().drop { $0 == " " }.reversed()))
    }
    return line.filter { if case .text(let text) = $0 { !text.isEmpty } else { true } }
  }

  /// How many images and files the message carries.
  public static func attachmentCount(of message: ControlOutput.QueuedMessage) -> Int {
    message.segments.filter {
      switch $0 {
      case .image, .file: true
      case .text, .mention, .unrecognized: false
      }
    }.count
  }
}
