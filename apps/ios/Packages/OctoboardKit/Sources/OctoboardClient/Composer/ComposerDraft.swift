import Foundation
import OctoboardProtocol

/// A chip held in the composer's text ("Chips" in `docs/product/message-composer.md`): a mention of a file, a directory or
/// a session, shown by its `label` and sent as its `content`; or an image or file attached to the message, by the id of
/// its `ComposerAttachment`, which holds its name, its route and, once the daemon has it, its path.
public enum ComposerToken: Hashable, Sendable {
  case mention(Mention)
  case attachment(UUID)

  /// A mention, as the protocol carries it.
  public struct Mention: Hashable, Sendable {
    public var kind: ControlInput.MentionKind
    public var label: String
    public var content: String

    public init(kind: ControlInput.MentionKind, label: String, content: String) {
      self.kind = kind
      self.label = label
      self.content = content
    }
  }
}

/// The composer's text as the draft holds it: a string in which each chip stands as its marker (`TOKEN_OPEN`, the
/// token written out, `TOKEN_CLOSE`), as the desktop's draft holds it (`draftSegments.ts`). Every string operation of a
/// plain draft (appending a quote, comparing what was sent, joining a draft set aside) works on it unchanged, and a chip
/// is never split, since the editor holds it as one character. Unlike the desktop's numbered markers, a marker carries
/// its whole token, so nothing outside the string is needed to read it back; nothing outside the app sees a marker.
public enum ComposerDraft {
  /// What opens and closes a chip's marker in a draft.
  public static let tokenOpen: Character = "\u{FFF9}"
  public static let tokenClose: Character = "\u{FFFB}"
  /// The character the editor holds for a chip (an attachment's): a chip ends a word, as whitespace does.
  public static let chipCharacter: Character = "\u{FFFC}"

  /// A piece of a draft: text, or a chip.
  public enum Piece: Equatable, Sendable {
    case text(String)
    case token(ComposerToken)
  }

  /// The marker `token` stands as in a draft.
  public static func marker(_ token: ComposerToken) -> String {
    let body: String
    switch token {
    case .attachment(let id):
      body = "a" + id.uuidString
    case .mention(let mention):
      let fields = [mention.kind.rawValue, mention.label, mention.content]
      body = "m" + fields.map { Data($0.utf8).base64EncodedString() }.joined(separator: ".")
    }
    return String(tokenOpen) + body + String(tokenClose)
  }

  /// The token a marker's body (between its open and close) writes; nil for one this build cannot read.
  static func token(ofBody body: Substring) -> ComposerToken? {
    guard let kind = body.first else { return nil }
    let rest = body.dropFirst()
    switch kind {
    case "a":
      return UUID(uuidString: String(rest)).map { .attachment($0) }
    case "m":
      let fields = rest.split(separator: ".", omittingEmptySubsequences: false).map {
        Data(base64Encoded: String($0)).flatMap { String(data: $0, encoding: .utf8) }
      }
      guard fields.count == 3, let kind = fields[0], let label = fields[1], let content = fields[2] else { return nil }
      return .mention(.init(kind: ControlInput.MentionKind(rawValue: kind), label: label, content: content))
    default:
      return nil
    }
  }

  /// `draft` as its pieces in order: each marker its token (one this build cannot read dropped), the text between them
  /// as text, neighbouring texts joined, none empty.
  public static func pieces(of draft: String) -> [Piece] {
    var pieces: [Piece] = []
    func addText(_ text: Substring) {
      guard !text.isEmpty else { return }
      if case .text(let last) = pieces.last {
        pieces[pieces.count - 1] = .text(last + text)
      } else {
        pieces.append(.text(String(text)))
      }
    }
    var rest = draft[...]
    while let open = rest.firstIndex(of: tokenOpen) {
      guard let close = rest[open...].firstIndex(of: tokenClose) else { break }
      addText(rest[..<open])
      if let token = token(ofBody: rest[rest.index(after: open)..<close]) { pieces.append(.token(token)) }
      rest = rest[rest.index(after: close)...]
    }
    addText(rest)
    return pieces
  }

  /// `pieces` written as a draft, each token as its marker.
  public static func draft(of pieces: [Piece]) -> String {
    pieces.map { piece in
      switch piece {
      case .text(let text): text
      case .token(let token): marker(token)
      }
    }.joined()
  }

  /// `draft` as the editor holds it: each chip one `chipCharacter`, in the order of `tokens(in:)`.
  public static func fieldText(of draft: String) -> String {
    pieces(of: draft).map { piece in
      switch piece {
      case .text(let text): plain(text)
      case .token: String(chipCharacter)
      }
    }.joined()
  }

  /// The tokens of `draft`'s chips, in order.
  public static func tokens(in draft: String) -> [ComposerToken] {
    pieces(of: draft).compactMap { piece in
      if case .token(let token) = piece { return token }
      return nil
    }
  }

  /// The draft that `text` holds, text in which each `chipCharacter` is one of `tokens` in order (the editor's text, or
  /// such text with new markers placed in it): each chip character the next token's marker, one beyond the tokens
  /// dropped.
  public static func draft(ofField text: String, tokens: [ComposerToken]) -> String {
    var remaining = tokens[...]
    var written = ""
    for character in text {
      if character == chipCharacter {
        if let token = remaining.popFirst() { written += marker(token) }
      } else {
        written.append(character)
      }
    }
    return written
  }

  /// `text` with any chip marker or chip character taken out: text that came from elsewhere (a quote, a path) holds no
  /// chip of its own.
  public static func plain(_ text: String) -> String {
    String(text.filter { $0 != tokenOpen && $0 != tokenClose && $0 != chipCharacter })
  }

  /// The ids of the attachments placed in `draft`, in their order.
  public static func placedAttachments(in draft: String) -> [UUID] {
    pieces(of: draft).compactMap { piece in
      if case .token(.attachment(let id)) = piece { return id }
      return nil
    }
  }

  public static func removingAttachment(_ id: UUID, from draft: String, attachments: [ComposerAttachment]) -> String {
    let addedSpace = attachments.first { $0.id == id }?.addedSpace == true
    let marker = marker(.attachment(id))
    let text = addedSpace ? draft.replacingOccurrences(of: marker + " ", with: "") : draft
    return removing(attachments: [id], from: text)
  }

  /// `draft` with the chips of the attachments `ids` taken out.
  public static func removing(attachments ids: Set<UUID>, from draft: String) -> String {
    guard !ids.isEmpty else { return draft }
    return Self.draft(
      of: pieces(of: draft).filter { piece in
        if case .token(.attachment(let id)) = piece { return !ids.contains(id) }
        return true
      })
  }

  /// What a chip sends as text: a mention its content, an attachment its path as it is pasted (`pastedPath`), its name
  /// while it has none; nothing for an attachment `attachments` does not hold. A copy of the editor's text writes each
  /// chip this way.
  public static func sent(_ token: ComposerToken, attachments: [ComposerAttachment]) -> String {
    switch token {
    case .mention(let mention):
      return mention.content
    case .attachment(let id):
      guard let attachment = attachments.first(where: { $0.id == id }) else { return "" }
      return attachment.path.map(pastedPath) ?? attachment.name
    }
  }

  /// The text `draft` sends, each chip written as what it sends (`sent`).
  public static func expanded(_ draft: String, attachments: [ComposerAttachment]) -> String {
    pieces(of: draft).map { piece in
      switch piece {
      case .text(let text): text
      case .token(let token): sent(token, attachments: attachments)
      }
    }.joined()
  }

  /// `path` as it is pasted: a path with whitespace in single quotes as a POSIX shell quotes it, as a terminal quotes a
  /// file dropped on it, since an agent splits an unquoted one at the space (the UI's `pastedPath`).
  public static func pastedPath(_ path: String) -> String {
    guard path.contains(where: \.isWhitespace) else { return path }
    return "'" + path.replacingOccurrences(of: "'", with: "'\\''") + "'"
  }

  /// The segments the message in `draft` goes as: its text and mentions in order, each attachment placed in it an image
  /// or a file by its path (`ComposerAttachment.route`); an attachment with no path yet, or that `attachments` does not
  /// hold, is left out.
  public static func segments(of draft: String, attachments: [ComposerAttachment]) -> [ControlInput.MessageSegment] {
    pieces(of: draft).compactMap { piece in
      switch piece {
      case .text(let text):
        return .text(.init(text: text))
      case .token(.mention(let mention)):
        return .mention(.init(mention: mention.kind, label: mention.label, content: mention.content))
      case .token(.attachment(let id)):
        guard let attachment = attachments.first(where: { $0.id == id }), let path = attachment.path else {
          return nil
        }
        return attachment.route == .messageImage ? .image(.init(path: path)) : .file(.init(path: path))
      }
    }
  }

  /// The chip that ends at `offset` of `text`, the editor's (each chip one `chipCharacter`), else the one that starts
  /// there: the chip the caret sits next to, by its place among the chips (`tokens`, in order). Nil where neither side
  /// is a chip.
  public static func chip(at offset: Int, in text: String, tokens: [ComposerToken]) -> ComposerToken? {
    let characters = Array(text)
    let chipIndex = { (position: Int) -> ComposerToken? in
      guard position >= 0, position < characters.count, characters[position] == chipCharacter else { return nil }
      let index = characters[..<position].filter { $0 == chipCharacter }.count
      return tokens.indices.contains(index) ? tokens[index] : nil
    }
    return chipIndex(offset - 1) ?? chipIndex(offset)
  }
}
