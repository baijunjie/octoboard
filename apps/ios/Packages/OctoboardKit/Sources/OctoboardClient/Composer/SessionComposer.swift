import Foundation
import Observation
import OctoboardProtocol

/// What a session's composer can send, from its provider's capabilities and its daemon's snapshot.
public struct ComposerCapabilities: Equatable, Sendable {
  /// The provider takes images attached to a message (`message_images`).
  public var takesImages: Bool
  /// The provider runs a slash command sent as one (`slash_commands`).
  public var takesCommands: Bool
  /// The daemon's attachment limits; nil for a daemon that takes no attachments.
  public var attachmentLimits: ControlOutput.AttachmentLimits?
  /// The daemon keeps a composer queue (`DeviceStore.queueOffered`): a message goes onto it with
  /// `create_queued_message`, sent now or queued by the send mode, rather than with `send_message`.
  public var queueOffered: Bool

  public init(
    takesImages: Bool, takesCommands: Bool, attachmentLimits: ControlOutput.AttachmentLimits?,
    queueOffered: Bool = false
  ) {
    self.takesImages = takesImages
    self.takesCommands = takesCommands
    self.attachmentLimits = attachmentLimits
    self.queueOffered = queueOffered
  }

  /// A composer that sends text alone.
  public static let none = ComposerCapabilities(takesImages: false, takesCommands: false, attachmentLimits: nil)

  /// The capabilities of `session` as `store` holds them; none for a provider the daemon does not serve.
  @MainActor public static func of(_ session: ControlOutput.Session, in store: DeviceStore) -> ComposerCapabilities {
    let capabilities = store.provider(session.agent)?.capabilities
    return ComposerCapabilities(
      takesImages: capabilities?.messageImages ?? false, takesCommands: capabilities?.slashCommands ?? false,
      attachmentLimits: store.attachmentLimits, queueOffered: store.queueOffered)
  }

  /// Whether a photo can be attached: as an image, or as a file.
  public var canAttachImages: Bool { takesImages || attachmentLimits != nil }
  /// Whether any file can be attached.
  public var canAttachFiles: Bool { attachmentLimits != nil }
}

/// A file attached in the composer, held until the message it goes with is sent.
public struct ComposerAttachment: Identifiable, Equatable, Sendable {
  public enum State: Equatable, Sendable {
    /// Waiting for the device's connection to have room for another upload of its kind (`UploadSlots`).
    case waiting(total: Int)
    /// Going up to the daemon: `sent` of `total` bytes so far.
    case uploading(sent: Int, total: Int)
    /// Saved on the daemon's host at `path`.
    case ready(path: String)
  }

  public let id: UUID
  /// The file's name where it came from.
  public var name: String
  public var route: AttachmentRoute
  public var state: State
  public var addedSpace = false

  /// The part uploaded, from 0 to 1.
  public var fraction: Double {
    switch state {
    case .waiting: 0
    case .uploading(let sent, let total): total > 0 ? Double(sent) / Double(total) : 0
    case .ready: 1
    }
  }

  public var path: String? {
    if case .ready(let path) = state { return path }
    return nil
  }
}

/// A slash command typed in the composer: one line whose first word is `/` and a command name.
public enum SlashCommand {
  /// The command `text` holds, trimmed; nil when it is not one. A path (`/usr/bin`) is not a command.
  public static func command(in text: String) -> String? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.contains(where: \.isNewline) else { return nil }
    let name = trimmed.prefix { !$0.isWhitespace }
    guard name.count > 1, name.first == "/" else { return nil }
    let rest = name.dropFirst()
    guard let first = rest.first, first.isLetter || first.isNumber else { return nil }
    let allowed = rest.allSatisfy { $0.isLetter || $0.isNumber || "_-:.".contains($0) }
    return allowed ? trimmed : nil
  }
}

/// A session's native composer: the draft, the files attached to it, the send under way, and what the daemon said of
/// the messages in place — a refusal of the last send (the session waits on the user, trust is pending, nothing left
/// to send, a command the agent would not run) and the notices about its messages (held, not sent), until withdrawn or
/// dismissed.
@MainActor
@Observable
public final class SessionComposer {
  public typealias Request = @MainActor (ControlInput.RequestBody) async throws(RequestError) -> ControlOutput.Event

  public let session: String
  /// The text being written, kept while the session's view comes and goes.
  public var draft = ""
  public internal(set) var sending = false {
    didSet { if sending { sendStartedAt = bannerSequence } }
  }
  /// Why the last send was refused, until the draft changes or a send succeeds.
  public internal(set) var refusal: DaemonError? {
    didSet {
      guard let refusal else { return }
      // A send can fail by both a broadcast and its reply, in either order. Share an arrival
      // for that pair, but let a fresh attempt announce even the same failure again.
      if notices.contains(where: { matchesRefusal($0) }), let key = noticeKeys[refusal.code] {
        refusalKey = key < sendStartedAt ? key : nextBannerKey()
        noticeKeys[refusal.code] = refusalKey
      } else {
        refusalKey = nextBannerKey()
      }
    }
  }

  // Only the composer owns these dismissals. Negative keys keep repeated arrivals distinct from the
  // daemon's timestamped notices and from each other, even when the same send fails twice.
  private var bannerSequence = 0
  private var sendStartedAt = 0
  private var refusalKey = 0
  private var noticeKeys: [String: Int] = [:]

  // The daemon words the same failure differently for the sender and for other windows.
  private func matchesRefusal(_ notice: DaemonError) -> Bool {
    notice.code == refusal?.code && notice.params == refusal?.params
  }

  private func nextBannerKey() -> Int {
    bannerSequence -= 1
    return bannerSequence
  }

  public var bannerItems: [BannerItem] {
    func item(_ error: DaemonError, _ key: Int) -> BannerItem {
      .notice(.init(code: error.code, params: error.params, message: error.message, at: key))
    }
    var items: [BannerItem] = []
    if let refusal { items.append(item(refusal, refusalKey)) }
    for notice in shownNotices.reversed() {
      if let key = noticeKeys[notice.code] { items.append(item(notice, key)) }
    }
    return items
  }

  /// Only dismiss arrivals included in the tapped banner. An event may have replaced one since it rendered.
  func dismissBannerItems(_ keys: Set<BannerItemKey>) {
    for item in bannerItems where keys.contains(item.key(in: session)) {
      guard case .notice(let notice) = item else { continue }
      if notice.at == refusalKey { clearRefusal() }
      dismiss(code: notice.code)
    }
  }

  /// The notices about this session's messages, oldest first, one per code.
  public private(set) var notices: [DaemonError] = []
  /// The files attached, in the order they were picked.
  public internal(set) var attachments: [ComposerAttachment] = []
  /// The edit of a queued message under way, which the editor then holds; nil while a new message is written.
  public internal(set) var editing: QueueEdit?
  /// Counts the times the draft became another text to write, whose undo history starts afresh in the editor, so an
  /// undo never brings back what went: a message sent or saved, an edit begun or ended, and an attachment dropped for
  /// good with its chip (removed, or refused on its way).
  public internal(set) var histories = 0
  /// Whether an edit was ended by a change made elsewhere to the message it edited, and the user is still to be told
  /// that the edit is kept as a new message (`composer.editKeptAsNew`): the interface shows the toast and marks it told
  /// (`editKeptTold`), so a composer whose view is away tells it when the view returns.
  public internal(set) var editKeptUntold = false
  /// The session's queue as the daemon last sent it; nil until it has sent one since this composer was made.
  @ObservationIgnored var queue: [ControlOutput.QueuedMessage]?
  // Photos compete for the remaining image slots in selection order, even when one needs an iCloud download.
  @ObservationIgnored private var lastPhotoImport: Task<Void, Never>?
  @ObservationIgnored var uploads: [UUID: Task<Void, Never>] = [:]
  /// The upload slots of the device's connection, shared by all its composers.
  @ObservationIgnored private let slots: UploadSlots

  /// The picker the editor opens as a mention is typed.
  public let mentions: MentionPicker

  /// `sleep` waits out the mention picker's debounce (`MentionPicker`).
  public init(
    session: String, slots: UploadSlots = UploadSlots(),
    sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) }
  ) {
    self.session = session
    self.slots = slots
    mentions = MentionPicker(session: session, sleep: sleep)
  }

  /// Counts the times something was written into the draft for the user to go on typing (a quote): the composer
  /// takes keyboard focus on each.
  public internal(set) var focusRequests = 0

  /// A viewer may close while the session is still off screen. Consumed once the editor is back.
  public var viewerFocusPending = false

  /// Puts a chip's marker in the draft at the editor's caret, as an edit of the user's (one undo step), where the editor
  /// is on screen; set by the editor while it shows. Without one, or while a message is on its way (when the editor's
  /// text is read-only), the marker goes at the end of the draft.
  /// Returns whether the edit added a space of its own after the chip.
  @ObservationIgnored public var placer: (@MainActor (String) -> Bool)?

  /// Adds `text` to the end of the draft as a block quote (`QuotedText`), without sending it, and asks for the
  /// composer's focus. Nothing happens for text with nothing to quote.
  @discardableResult
  public func quote(_ text: String, requestFocus: Bool = true) -> Bool {
    let quoted = QuotedText.appending(ComposerDraft.plain(text), to: draft)
    guard quoted != draft else { return false }
    draft = quoted
    refusal = nil
    if requestFocus { focusRequests += 1 }
    return true
  }

  /// Adds a project entry's `path`, relative to the project's root, to the end of the draft on a line of its own, as a
  /// file mention sends it (`ComposerDraft.pastedPath`), without sending it: Add as context ("Text from elsewhere" in
  /// `docs/product/message-composer.md`). A draft of blanks alone is replaced.
  public func addContext(_ path: String) {
    let written = ComposerDraft.pastedPath(ComposerDraft.plain(path))
    guard !written.isEmpty else { return }
    draft = QuotedText.appendingLine(written, to: draft)
    refusal = nil
  }

  /// The attachments whose chips are in the draft, in their order: those alone are sent and waited for, so an image or
  /// file whose chip was deleted (an undo may bring it back) neither holds the send back nor goes with it.
  public var placedAttachments: [ComposerAttachment] {
    ComposerDraft.placedAttachments(in: draft).compactMap { id in attachments.first { $0.id == id } }
  }

  /// Whether there is anything to send and every attachment placed in the draft has arrived.
  public var canSend: Bool {
    let placed = placedAttachments
    guard !sending, !placed.contains(where: { $0.path == nil }) else { return false }
    return !placed.isEmpty
      || !ComposerDraft.expanded(draft, attachments: placed).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  /// The notices shown: those not already told by the refusal of the same code, which the daemon sends both ways.
  public var shownNotices: [DaemonError] {
    notices.filter { $0.code != refusal?.code }
  }

  /// How many images the message carries so far: those placed in the draft.
  public var imagesHeld: Int {
    placedAttachments.filter { $0.route == .messageImage }.count
  }

  /// Sends the draft through `request`: a slash command alone with `send_command` where the provider runs commands (its
  /// mentions written as what they send, the command being one text), anything else with `send_message`, its segments
  /// the draft's text, mentions and placed attachments in their order (`queuedFields`). The draft and the attachments
  /// sent are cleared once the daemon took them, an attachment whose chip was not in the draft having its upload
  /// cancelled; kept with the refusal otherwise. A dropped connection keeps them without a refusal.
  ///
  /// To a daemon that keeps a composer queue the message goes with `create_queued_message` instead (`sendQueued`).
  /// The `send_message` path stays for a daemon that predates the queue, where the desktop offers no composer at all
  /// (`docs/product/composer-queue.md`): the app had this composer before the queue, and a person connected to an
  /// older daemon must not lose the action.
  ///
  /// An edit begun while the message was out, whose queued message changed or left the queue meanwhile, ends once the
  /// send has (`queueChanged`).
  public func send(
    capabilities: ComposerCapabilities = .none, mode: ControlInput.SendMode? = nil, request: Request
  ) async {
    guard editing == nil else { return }
    if capabilities.queueOffered {
      await sendQueued(capabilities: capabilities, mode: mode, request: request)
      endOvertakenEdit()
      return
    }
    guard canSend else { return }
    let text = draft
    let held = attachments
    let fields = queuedFields(capabilities: capabilities)
    let body: ControlInput.RequestBody
    if fields.command {
      body = .sendCommand(.init(session: session, command: Self.commandText(text)))
    } else {
      body = .sendMessage(.init(session: session, segments: fields.segments))
    }
    sending = true
    refusal = nil
    defer { sending = false }
    do {
      _ = try await request(body)
      // What was sent leaves; what a quote added meanwhile (the field is read-only while sending) stays.
      (draft, attachments) = Self.left(after: (text, held), in: (draft, attachments))
      cancelUploads(of: held)
      histories += 1
    } catch .daemon(let error) {
      refusal = error
    } catch {}
  }

  /// Attaches a file, its chip placed at the editor's caret (`placer`): uploaded by its route (`AttachmentRoute.of`) as
  /// soon as the device's connection has room for it (`UploadSlots`), with its progress shown, and held until it is sent
  /// or removed. `imageFormat` is the format of an image the daemon takes as it is, nil for any other file. A file that
  /// cannot be attached (or read) is told to `failed` and not held; a dropped connection drops it quietly.
  public func attach(
    _ source: sending any AttachmentSource, name: String, imageFormat: PastedImage.Format?, trailingSpace: Bool = true,
    capabilities: ComposerCapabilities, request: @escaping Request,
    failed: @escaping @MainActor (DaemonError) -> Void
  ) {
    guard
      let route = AttachmentRoute.of(
        imageFormat: imageFormat, size: source.size, takesImages: capabilities.takesImages, imagesHeld: imagesHeld,
        limits: capabilities.attachmentLimits)
    else {
      failed(Self.imagesOnly(name))
      return
    }
    // An image going as one is sent from memory: its bytes are read now, and a file that cannot be read is told.
    var image: Data?
    if route == .messageImage {
      guard let bytes = try? source.read(offset: 0, count: source.size), bytes.count == source.size else {
        failed(Self.unreadable(name))
        return
      }
      image = bytes
    }
    let id = reserve(name: name, route: route, total: source.size, trailingSpace: trailingSpace)
    upload(
      id, source: source, name: name, route: route, image: image, capabilities: capabilities, request: request,
      failed: failed)
  }

  public enum LibraryItem: Sendable {
    case image(name: String, data: Data, format: PastedImage.Format?)
    case file(name: String, source: any AttachmentSource & Sendable)
  }

  /// Place the chip before Photos starts exporting, so sending, editing and cancelling see the whole selection.
  public func attachLibraryItem(
    name: String, isVideo: Bool, load: @escaping @MainActor () async -> LibraryItem?,
    capabilities: ComposerCapabilities, request: @escaping Request, failed: @escaping @MainActor (DaemonError) -> Void
  ) {
    let id = reserve(name: name, route: .file, total: 0, trailingSpace: true)
    let previous = isVideo ? nil : lastPhotoImport
    let task = Task { [weak self] in
      await previous?.value
      guard !Task.isCancelled else { return }
      let loaded = await load()
      guard !Task.isCancelled, let self else { return }
      guard let loaded else {
        finish(id, .failed(Self.unreadable(name)), failed: failed)
        return
      }
      let source: any AttachmentSource
      let filename: String
      let image: Data?
      let format: PastedImage.Format?
      switch loaded {
      case .image(let name, let bytes, let type):
        (filename, source, image, format) = (name, DataAttachmentSource(bytes), bytes, type)
      case .file(let name, let file):
        (filename, source, image, format) = (name, file, nil, nil)
      }
      let held: Int
      if let aside = editing?.setAside, aside.attachments.contains(where: { $0.id == id }) {
        let placed = Set(ComposerDraft.placedAttachments(in: aside.draft))
        held = aside.attachments.filter { placed.contains($0.id) && $0.route == .messageImage }.count
      } else {
        held = imagesHeld
      }
      let size = source.size
      guard
        let route = AttachmentRoute.of(
          imageFormat: format, size: size, takesImages: capabilities.takesImages, imagesHeld: held,
          limits: capabilities.attachmentLimits)
      else {
        finish(id, .failed(Self.imagesOnly(filename)), failed: failed)
        return
      }
      updateAttachment(id) {
        $0.name = filename
        $0.route = route
        $0.state = .waiting(total: size)
      }
      upload(
        id, source: source, name: filename, route: route, image: image, capabilities: capabilities, request: request,
        failed: failed)
    }
    uploads[id] = task
    if !isVideo { lastPhotoImport = task }
  }

  private func reserve(name: String, route: AttachmentRoute, total: Int, trailingSpace: Bool) -> UUID {
    let id = UUID()
    attachments.append(ComposerAttachment(id: id, name: name, route: route, state: .waiting(total: total)))
    let addedSpace = place(ComposerDraft.marker(.attachment(id)) + (trailingSpace ? " " : ""))
    updateAttachment(id) { $0.addedSpace = addedSpace }
    return id
  }

  private func upload(
    _ id: UUID, source: sending any AttachmentSource, name: String, route: AttachmentRoute, image: Data?,
    capabilities: ComposerCapabilities, request: @escaping Request, failed: @escaping @MainActor (DaemonError) -> Void
  ) {
    let session = session
    let total = source.size
    let slots = slots
    let kind: UploadSlots.Kind = route == .messageImage ? .image : .attachment
    uploads[id] = Task { [weak self] in
      guard await slots.acquire(kind) else { return }
      defer { slots.release(kind) }
      self?.advance(id, sent: 0, total: total)
      let progress: (Int) -> Void = { sent in self?.advance(id, sent: sent, total: total) }
      let outcome: UploadOutcome
      switch route {
      case .messageImage:
        do throws(PastedImage.Failure) {
          outcome = .saved(
            try await PastedImage.save(image ?? Data(), session: session, request: request, progress: progress))
        } catch {
          outcome = .failed(Self.error(of: error, name: name))
        }
      case .file:
        do throws(AttachmentUpload.Failure) {
          guard let limits = capabilities.attachmentLimits else { throw .request(.connectionLost) }
          outcome = .saved(
            try await AttachmentUpload.save(
              source, name: name, session: session, limits: limits, request: request, progress: progress))
        } catch {
          outcome = .failed(Self.error(of: error, name: name))
        }
      }
      self?.finish(id, outcome, failed: failed)
    }
  }

  /// Removes an attachment and its chip for good (VoiceOver's Remove and Cancel on the chip), cancelling its upload,
  /// which then discards what the daemon holds of it.
  public func remove(_ id: UUID) {
    // The text is read-only while a message is on its way, as the editor offers no Remove meanwhile.
    guard !sending else { return }
    uploads.removeValue(forKey: id)?.cancel()
    draft = ComposerDraft.removingAttachment(id, from: draft, attachments: attachments)
    attachments.removeAll { $0.id == id }
    histories += 1
  }

  /// Puts `marker` in the draft: at the editor's caret where it is on screen (`placer`), else at the end. While a
  /// message is on its way the editor's text is read-only (`type`), so it goes at the end, where it stays once the
  /// message has gone (`left(after:in:)`).
  private func place(_ marker: String) -> Bool {
    if let placer, !sending {
      return placer(marker)
    }
    draft += marker
    return marker.hasSuffix(" ")
  }

  /// Drops every attachment, cancelling the uploads under way and those waiting their turn, for a session that is
  /// gone.
  public func discard() {
    for upload in uploads.values { upload.cancel() }
    uploads.removeAll()
    lastPhotoImport = nil
    attachments.removeAll()
    editing = nil
  }

  /// Takes what the field holds after the person typed: written to the draft, except while a message is on its way,
  /// when the draft is read-only so that what was sent leaves it whole ("Sending a message" in
  /// `docs/product/message-composer.md`). Returns the text the field is to show: the draft as it now stands.
  @discardableResult
  public func type(_ text: String) -> String {
    if !sending, text != draft { draft = text }
    return draft
  }

  /// Drops the refusal shown (the draft changed).
  public func clearRefusal() {
    refusal = nil
  }

  /// Dismisses the notice with `code`.
  public func dismiss(code: String) {
    noticeKeys.removeValue(forKey: code)
    notices.removeAll { $0.code == code }
  }

  func noticed(_ notice: ControlOutput.Event.SessionNotice) {
    let error = DaemonError(code: notice.code, params: notice.params, message: notice.message)
    notices.removeAll { $0.code == notice.code }
    noticeKeys[notice.code] = matchesRefusal(error) ? refusalKey : nextBannerKey()
    notices.append(error)
  }

  func withdrawn(code: String) {
    dismiss(code: code)
  }

  /// How an upload ended: saved at a path, or not, with the failure to tell where there is one.
  private enum UploadOutcome {
    case saved(String)
    case failed(DaemonError?)
  }

  private func advance(_ id: UUID, sent: Int, total: Int) {
    updateAttachment(id) { $0.state = .uploading(sent: sent, total: total) }
  }

  private func finish(_ id: UUID, _ outcome: UploadOutcome, failed: @MainActor (DaemonError) -> Void) {
    uploads[id] = nil
    switch outcome {
    case .saved(let path):
      updateAttachment(id) { $0.state = .ready(path: path) }
    case .failed(let error):
      let inEditor = attachments.contains { $0.id == id }
      let held = inEditor || editing?.setAside.attachments.contains { $0.id == id } == true
      guard held else { return }
      // Told only where its chip is in the text (an undo may have brought it back); one whose chip was deleted
      // leaves without a word. Either way, held by the editor's text, its undo history starts afresh, so no undo
      // brings back a chip of a file that is gone; the message set aside has no history of its own.
      let placed =
        ComposerDraft.placedAttachments(in: draft).contains(id)
        || ComposerDraft.placedAttachments(in: editing?.setAside.draft ?? "").contains(id)
      draft = ComposerDraft.removingAttachment(id, from: draft, attachments: attachments)
      attachments.removeAll { $0.id == id }
      if var edit = editing {
        edit.setAside.draft = ComposerDraft.removingAttachment(
          id, from: edit.setAside.draft, attachments: edit.setAside.attachments)
        edit.setAside.attachments.removeAll { $0.id == id }
        editing = edit
      }
      if inEditor { histories += 1 }
      if placed, let error { failed(error) }
    }
  }

  /// Changes the attachment `id`, in the editor or in the message set aside while a queued message is edited, whose
  /// uploads go on meanwhile.
  private func updateAttachment(_ id: UUID, _ change: (inout ComposerAttachment) -> Void) {
    if let index = attachments.firstIndex(where: { $0.id == id }) {
      change(&attachments[index])
    } else if let index = editing?.setAside.attachments.firstIndex(where: { $0.id == id }) {
      change(&editing!.setAside.attachments[index])
    }
  }

  /// A file neither route can carry: the daemon takes no attachments, and the file is not an image it can take.
  static func imagesOnly(_ name: String) -> DaemonError {
    let limit = String(PastedImage.maxBytes / 1024 / 1024)
    return DaemonError(
      code: "dropped_file_images_only", params: ["name": name, "limit_mib": limit],
      message:
        "\(name) cannot be attached, because the daemon this session runs on is too old to take anything but PNG, "
        + "JPEG, GIF and WebP images up to \(limit) MiB.")
  }

  /// A file whose bytes could not be read.
  public static func unreadable(_ name: String) -> DaemonError {
    DaemonError(code: "dropped_file_unreadable", params: ["name": name], message: "\(name) could not be read.")
  }

  /// The failure to tell for an attachment that did not arrive; nil for one cancelled or cut off by the connection.
  static func error(of failure: AttachmentUpload.Failure, name: String) -> DaemonError? {
    switch failure {
    case .empty:
      return DaemonError(code: "dropped_file_empty", params: ["name": name], message: "\(name) is empty.")
    case .tooLarge(let limit):
      let mib = String(limit / 1024 / 1024)
      return DaemonError(
        code: "dropped_file_too_large", params: ["name": name, "limit_mib": mib],
        message: "\(name) is larger than \(mib) MiB.")
    case .unreadable:
      return unreadable(name)
    case .cancelled, .request(.connectionLost), .request(.notConnected):
      return nil
    case .request(.daemon(let error)):
      return error
    }
  }

  static func error(of failure: PastedImage.Failure, name: String) -> DaemonError? {
    switch failure {
    case .tooLarge: error(of: AttachmentUpload.Failure.tooLarge(limit: PastedImage.maxBytes), name: name)
    case .cancelled: nil
    case .request(let request): error(of: AttachmentUpload.Failure.request(request), name: name)
    }
  }
}
