import Foundation
import OctoboardProtocol

/// The edit of a queued message under way in a session's composer ("Editing a queued message" in
/// `docs/product/message-composer.md`): the editor holds the message as it was written, its mentions, images and files
/// as chips where they stood, and the new message that was being written waits aside until the edit ends.
public struct QueueEdit: Equatable, Sendable {
  /// The new message set aside: its text and its attachments, whose uploads go on meanwhile.
  public struct SetAside: Equatable, Sendable {
    public var draft: String
    public var attachments: [ComposerAttachment]
  }

  /// The id of the queued message edited.
  public let message: String
  /// The draft the message was loaded as when the edit began: Save sends the message's segments only where the draft
  /// changed, so the daemon keeps the files it moved in for the message.
  let loaded: String
  /// The content the save and the mode put back are for, which the daemon checks (`QueuedMessageBase`): the message's
  /// as the edit began, or as a save left it once the edit has ended.
  var base: ControlInput.QueuedMessageBase
  public internal(set) var setAside: SetAside
  /// The mode the message waits in once the edit ends: `when_idle` for one held back as manual while it is edited, or
  /// chosen during the edit; nil for one that stays manual.
  public internal(set) var restoreMode: ControlInput.QueuedMode?
  /// Whether the edit's save is on its way: until its answer the edit is neither cancelled nor left for another, as its
  /// mode put back meanwhile could send the message as it was before the save.
  public internal(set) var saving = false

  /// The mode the message's menu shows while it is edited: the one it goes back to afterwards.
  public var shownMode: ControlInput.QueuedMode { restoreMode ?? .manual }
}

/// A session's composer queue as the composer reads it and acts on it (`docs/product/composer-queue.md`).
extension SessionComposer {
  /// The mode a queued message waits in as this build reads it: a mode a newer daemon added reads as manual, the one
  /// that never sends by itself.
  public static func mode(of message: ControlOutput.QueuedMessage) -> ControlInput.QueuedMode {
    message.mode == .whenIdle ? .whenIdle : .manual
  }

  /// A session's default send mode as this build reads it (`Session.send_mode`); nil for one it does not know (a newer
  /// daemon's), which the composer shows as none chosen and leaves to the daemon by sending no mode.
  public static func sendMode(of session: ControlOutput.Session) -> ControlInput.SendMode? {
    switch session.sendMode {
    case .now: .now
    case .whenIdle: .whenIdle
    case .manual: .manual
    case .unrecognized: nil
    }
  }

  /// Whether the composer edits the queued `message`: every segment of it is one this build reads
  /// (`MessageSegments.readsEverySegment`), as the desktop's rule is.
  public static func isEditable(_ message: ControlOutput.QueuedMessage) -> Bool {
    MessageSegments.readsEverySegment(message)
  }

  /// The text a queued message carries: leading blank lines and trailing whitespace dropped, indentation kept.
  public static func queuedText(_ text: String) -> String {
    var lines = text.split(separator: "\n", omittingEmptySubsequences: false)
    while lines.count > 1, let first = lines.first, first.allSatisfy(\.isWhitespace) { lines.removeFirst() }
    var joined = lines.joined(separator: "\n")
    while let last = joined.last, last.isWhitespace { joined.removeLast() }
    return joined
  }

  /// The one text `draft` goes as where it is a slash command: trimmed, its mentions written as what they send.
  static func commandText(_ draft: String) -> String {
    ComposerDraft.expanded(queuedText(draft), attachments: []).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// The message the editor holds: its segments in order (its leading blank lines and trailing whitespace dropped), and
  /// whether it is a lone slash command, with no image or file placed in it, which goes as a command where the
  /// session's agent takes slash commands and as text otherwise; a command's segments are its text trimmed, its
  /// mentions kept as mentions (the desktop's `messageOfDraft`).
  func queuedFields(capabilities: ComposerCapabilities) -> (segments: [ControlInput.MessageSegment], command: Bool) {
    let placed = placedAttachments
    let text = Self.queuedText(draft)
    let command =
      placed.isEmpty && capabilities.takesCommands
      && SlashCommand.command(in: ComposerDraft.expanded(text, attachments: placed)) != nil
    let source = command ? text.trimmingCharacters(in: .whitespacesAndNewlines) : text
    return (ComposerDraft.segments(of: source, attachments: placed), command)
  }

  /// Puts the message the editor holds on the session's queue in `mode` (sent at once for `now`; with none, the
  /// daemon's default for the session), and takes what was sent out of the editor once the daemon has taken it: what
  /// was typed or attached meanwhile stays (in the message set aside, where an edit began meanwhile). A refusal keeps
  /// everything, with the refusal shown; a dropped connection keeps it without one.
  func sendQueued(capabilities: ComposerCapabilities, mode: ControlInput.SendMode?, request: Request) async {
    guard canSend else { return }
    let sent = (draft: draft, attachments: attachments)
    let fields = queuedFields(capabilities: capabilities)
    let body = ControlInput.RequestBody.createQueuedMessage(
      .init(
        session: session, segments: fields.segments, command: fields.command ? true : nil, mode: mode))
    sending = true
    refusal = nil
    defer { sending = false }
    do {
      _ = try await request(body)
    } catch .daemon(let error) {
      refusal = error
      return
    } catch {
      return
    }
    // An attachment whose chip was deleted goes with neither the message nor what is left: its upload stops.
    cancelUploads(of: sent.attachments)
    if var edit = editing {
      let left = Self.left(after: sent, in: (edit.setAside.draft, edit.setAside.attachments))
      edit.setAside = .init(draft: left.draft, attachments: left.attachments)
      editing = edit
    } else {
      (draft, attachments) = Self.left(after: sent, in: (draft, attachments))
      histories += 1
    }
  }

  /// What `current` holds once the message sent from `sent` has been taken: the text added since and the attachments
  /// added since. The text is none where it is unchanged, what was added after it where it only grew while the message
  /// was out (a quote appends), less the line break that set the addition apart, and all of it where it was changed
  /// otherwise; what went is never sent twice, and nothing written meanwhile is dropped.
  static func left(
    after sent: (draft: String, attachments: [ComposerAttachment]),
    in current: (draft: String, attachments: [ComposerAttachment])
  ) -> (draft: String, attachments: [ComposerAttachment]) {
    let sentIDs = Set(sent.attachments.map(\.id))
    let text: String
    if current.draft == sent.draft {
      text = ""
    } else if current.draft.hasPrefix(sent.draft) {
      let added = current.draft.dropFirst(sent.draft.count)
      text = String(added.first == "\n" ? added.dropFirst() : added)
    } else {
      text = current.draft
    }
    return (text, current.attachments.filter { !sentIDs.contains($0.id) })
  }

  /// `first` followed by `second` on a line of its own; either alone where the other is empty.
  static func joined(_ first: String, _ second: String) -> String {
    if second.isEmpty { return first }
    if first.isEmpty { return second }
    return first.hasSuffix("\n") ? first + second : first + "\n" + second
  }

  // MARK: - Editing a queued message

  /// Starts editing the queued `message`: its text, with its mentions, images and files as chips where they stood
  /// (`MessageSegments.editable`), takes the editor's place, and the new message being
  /// written there is set aside until the edit ends; editing another message ends that edit first as Cancel does.
  /// Nothing happens for a message the composer does not edit (`isEditable`), one whose content the queue no longer
  /// shows, or while an edit's save is on its way. A message waiting to go once the agent is idle is held back as manual
  /// while it is edited, so the daemon does not send it half-changed; its mode comes back when the edit ends. `windows`
  /// says the daemon's host spells paths with backslashes, for the files' names.
  public func edit(
    _ message: ControlOutput.QueuedMessage, windows: Bool, request: Request,
    failed: @MainActor (DaemonError) -> Void
  ) async {
    guard editing?.saving != true, let held = MessageSegments.editable(message, windows: windows),
      let base = MessageSegments.content(of: message)
    else { return }
    // `message` is the row as it was tapped: an edit of content the queue no longer shows would write over the new.
    if let queue, queue.first(where: { $0.id == message.id }).flatMap(MessageSegments.content(of:)) != base { return }
    let previous = leaveEdit()
    let setAside = QueueEdit.SetAside(draft: draft, attachments: attachments)
    let holdBack = Self.mode(of: message) == .whenIdle
    draft = held.draft
    attachments = held.attachments
    refusal = nil
    histories += 1
    editing = QueueEdit(
      message: message.id, loaded: held.draft, base: base, setAside: setAside,
      restoreMode: holdBack ? .whenIdle : nil)
    focusRequests += 1
    if let previous { await restoreMode(of: previous, request: request, failed: failed) }
    // Not for an edit that ended meanwhile, which would leave the message held with nothing to release it.
    if holdBack, editing?.message == message.id {
      await setMode(.manual, of: message.id, ignoringGone: true, request: request, failed: failed)
    }
  }

  /// Records `mode` as the one the message being edited waits in once the edit ends, sending nothing now: it stays held
  /// back as manual while it is edited.
  public func chooseEditedMode(_ mode: ControlInput.QueuedMode) {
    editing?.restoreMode = mode == .whenIdle ? .whenIdle : nil
  }

  /// Ends the edit under way without saving (Cancel): the new message set aside comes back, and the edited message's
  /// mode. Nothing happens while the edit's save is on its way, whose answer ends it.
  public func endEdit(request: Request, failed: @MainActor (DaemonError) -> Void) async {
    guard let edit = editing, !edit.saving else { return }
    refusal = nil
    if let ended = leaveEdit() { await restoreMode(of: ended, request: request, failed: failed) }
  }

  /// Takes the edit under way, if any, out of the editor: the message set aside comes back, or, where the queue already
  /// shows the edited message gone or changed (told while a new message was going out, `endOvertakenEdit`), the edit is
  /// kept after it. Returns the edit whose mode is to be put back: none for a message gone or changed.
  private func leaveEdit() -> QueueEdit? {
    guard let edit = editing else { return nil }
    if isOvertaken(edit) {
      keepOvertaken(edit)
      return nil
    }
    cancelUploads(of: attachments)
    draft = edit.setAside.draft
    attachments = edit.setAside.attachments
    editing = nil
    histories += 1
    return edit
  }

  /// Saves the edit under way to its queued message, sending its segments only where they changed, and ends the edit once
  /// the daemon has taken it, putting back the message's mode: the message set aside comes back, followed by what was
  /// typed or attached while the save was out. A refusal keeps the edit and is told to `failed`, which raises it as an
  /// alert ("Editing a queued message" in `docs/product/message-composer.md`); one for a message changed elsewhere
  /// (`write_conflict`) ends the edit, kept as a new message, and leaves the message's mode alone.
  public func saveEdit(
    capabilities: ComposerCapabilities, request: Request, failed: @MainActor (DaemonError) -> Void
  ) async {
    if let ended = await writeEdit(capabilities: capabilities, request: request, failed: failed) {
      await restoreMode(of: ended, request: request, failed: failed)
    } else {
      // The queue may have changed under the edit while the save was out; a refused save leaves that to end it here.
      endOvertakenEdit()
    }
  }

  /// Sends the edit under way to its queued message and ends it once the daemon has taken it. Returns the edit whose
  /// mode is to be put back, with the content the save left; nil where the daemon did not take it, or where the queue
  /// already shows content that is not the save's.
  private func writeEdit(
    capabilities: ComposerCapabilities, request: Request, failed: @MainActor (DaemonError) -> Void
  ) async -> QueueEdit? {
    guard let edit = editing, canSend else { return nil }
    let saved = (draft: draft, attachments: attachments)
    let fields = queuedFields(capabilities: capabilities)
    let unchanged = draft == edit.loaded
    let body = ControlInput.RequestBody.updateQueuedMessage(
      .init(
        session: session, message: edit.message, base: edit.base,
        segments: unchanged ? nil : fields.segments, command: fields.command))
    // As the daemon stores it: a command as its one text.
    let sent = ControlInput.QueuedMessageBase(
      segments: fields.command
        ? [.text(.init(text: Self.commandText(draft)))] : unchanged ? edit.base.segments : fields.segments,
      command: fields.command)
    sending = true
    editing?.saving = true
    refusal = nil
    defer {
      sending = false
      editing?.saving = false
    }
    let reply: ControlOutput.Event
    do {
      reply = try await request(body)
    } catch .daemon(let error) {
      if error.code == "write_conflict", let current = editing {
        keepAsNew(current)
        editKeptUntold = true
      }
      failed(error)
      return nil
    } catch {
      return nil
    }
    // The composer may have been dropped with its session while the save was out.
    guard var current = editing, current.message == edit.message else { return nil }
    let left = Self.left(after: saved, in: (draft, attachments))
    cancelUploads(of: saved.attachments)
    draft = Self.joined(current.setAside.draft, left.draft)
    attachments = current.setAside.attachments + left.attachments
    editing = nil
    histories += 1
    guard let content = savedContent(of: edit, sent: sent, reply: reply) else { return nil }
    current.base = content
    return current
  }

  /// The content the save of `edit` left its message with: as `reply` gives it, or `sent` where the daemon predates
  /// `base` and answers `ack`. Nil where the queue already shows the message replaced by another client since.
  private func savedContent(
    of edit: QueueEdit, sent: ControlInput.QueuedMessageBase, reply: ControlOutput.Event
  ) -> ControlInput.QueuedMessageBase? {
    var confirmed: ControlInput.QueuedMessageBase?
    if case .queuedMessageUpdated(let updated) = reply {
      confirmed = MessageSegments.content(segments: updated.content.segments, command: updated.content.command)
    }
    if let held = queue?.first(where: { $0.id == edit.message }) {
      let shown = MessageSegments.content(of: held)
      let own = confirmed.map { shown == $0 } ?? Self.stores(shown, sent: sent, over: edit.base)
      // The queue shows the message as before the save until the save's broadcast comes.
      guard own || shown == edit.base else { return nil }
    }
    return confirmed ?? sent
  }

  /// Whether `shown` is how a daemon stores the content `sent` in place of `base`: the same, but for the path of an
  /// image or file the save added, which the daemon may have moved.
  private static func stores(
    _ shown: ControlInput.QueuedMessageBase?, sent: ControlInput.QueuedMessageBase,
    over base: ControlInput.QueuedMessageBase
  ) -> Bool {
    guard let shown, shown.command == sent.command, shown.segments.count == sent.segments.count else { return false }
    return zip(shown.segments, sent.segments).allSatisfy { stored, sent in
      switch (stored, sent) {
      case (.image, .image), (.file, .file): stored == sent || !base.segments.contains(sent)
      default: stored == sent
      }
    }
  }

  /// Takes the session's queue as the daemon last sent it: an edit whose message has left it (sent, withdrawn from
  /// another client, or dropped), or has been changed elsewhere (its content, or whether it is a command), ends, and
  /// what the editor holds stays as a new message after the text set aside; a save would otherwise write over that
  /// content. For one changed, the user is then still to be told (`editKeptUntold`), and it keeps the mode it now has,
  /// whether or not this build reads what it now holds, since putting back When idle could send what another client
  /// wrote.
  public func queueChanged(_ messages: [ControlOutput.QueuedMessage]) {
    queue = messages
    endOvertakenEdit()
  }

  /// Ends the edit under way where the queue as last told no longer holds its message with the content the edit began
  /// from, as `queueChanged` says. Not while a save is out: its reply ends the edit itself, taking out what it sent,
  /// whichever of the reply and the broadcast comes first (`saveEdit`); a refused save leaves the edit to end here.
  func endOvertakenEdit() {
    guard let edit = editing, !sending, isOvertaken(edit) else { return }
    keepOvertaken(edit)
  }

  /// Whether the queue as last told holds the message of `edit` no longer, or with other content. A change of its mode
  /// or its place alone is none.
  private func isOvertaken(_ edit: QueueEdit) -> Bool {
    guard let queue else { return false }
    guard let held = queue.first(where: { $0.id == edit.message }) else { return true }
    return MessageSegments.content(of: held) != edit.base
  }

  /// Ends the overtaken `edit`, kept as a new message.
  private func keepOvertaken(_ edit: QueueEdit) {
    keepAsNew(edit)
    // Nothing to tell of a message that left the queue: its edit ended as the user expects.
    if queue?.contains(where: { $0.id == edit.message }) == true { editKeptUntold = true }
  }

  /// Ends `edit`, what the editor holds staying as a new message after the one set aside.
  private func keepAsNew(_ edit: QueueEdit) {
    draft = Self.joined(edit.setAside.draft, draft)
    attachments = edit.setAside.attachments + attachments
    editing = nil
    histories += 1
  }

  /// Marks the notice that an edit is kept as a new message as told.
  public func editKeptTold() {
    editKeptUntold = false
  }

  // MARK: - Acting on queued messages

  /// Sends the queued message `id` now, whatever its mode. Returns the daemon's refusal, nil when it was taken or the
  /// connection dropped.
  public func sendQueuedNow(_ id: String, request: Request) async -> DaemonError? {
    await perform(.sendQueuedMessage(.init(session: session, message: id)), request: request)
  }

  /// Ends the wait of the held message `id`, on no composer queue, on the session's input box.
  public func sendHeldNow(_ id: String, request: Request) async -> DaemonError? {
    await perform(.sendWaitingMessage(.init(session: session, message: id)), request: request)
  }

  /// Takes the queued message `id` off the queue.
  public func withdrawQueued(_ id: String, request: Request) async -> DaemonError? {
    await perform(.withdrawQueuedMessage(.init(session: session, message: id)), request: request)
  }

  /// Moves the queued message `id` to the end of the queue of the session `to` (`QueueTransfer`).
  public func transferQueued(_ id: String, to: String, request: Request) async -> DaemonError? {
    await perform(.transferQueuedMessage(.init(session: session, message: id, to: to)), request: request)
  }

  /// Moves the queued message `id` to `position` among the others.
  public func moveQueued(_ id: String, to position: Int, request: Request) async -> DaemonError? {
    await perform(
      .moveQueuedMessage(.init(session: session, message: id, position: max(0, position))), request: request)
  }

  /// Sets the session's default send mode, which every client shows.
  public func setSendMode(_ mode: ControlInput.SendMode, request: Request) async -> DaemonError? {
    await perform(.setSessionSendMode(.init(session: session, mode: mode)), request: request)
  }

  /// Picks the mode the queued message `id` waits in: recorded for the end of the edit for the message being edited
  /// (`chooseEditedMode`), set at once for any other.
  public func pickMode(
    _ mode: ControlInput.QueuedMode, of id: String, request: Request, failed: @MainActor (DaemonError) -> Void
  ) async {
    if editing?.message == id {
      chooseEditedMode(mode)
    } else {
      await setMode(mode, of: id, ignoringGone: false, request: request, failed: failed)
    }
  }

  /// Sets the mode the queued message `id` waits in, telling `failed` of a refusal. With `ignoringGone`, for an edit
  /// holding a message back or putting its mode back, a message the daemon has sent or dropped meanwhile has no mode
  /// left to change, so that refusal is not told. With `base`, the daemon refuses the mode for a message whose content is
  /// no longer that, which is not told either: the message keeps the mode it has. A daemon that predates `base` sets the
  /// mode whatever the content.
  func setMode(
    _ mode: ControlInput.QueuedMode, of id: String, base: ControlInput.QueuedMessageBase? = nil, ignoringGone: Bool,
    request: Request, failed: @MainActor (DaemonError) -> Void
  ) async {
    guard
      let error = await perform(
        .setQueuedMessageMode(.init(session: session, message: id, mode: mode, base: base)), request: request)
    else { return }
    if ignoringGone && error.code == "queued_message_not_found" { return }
    if base != nil && error.code == "write_conflict" { return }
    failed(error)
  }

  /// Puts back the mode the message `edit` edited waits in once the edit ends, for the content the edit is known by
  /// alone (`QueueEdit.base`); nothing for one that stays manual.
  func restoreMode(of edit: QueueEdit, request: Request, failed: @MainActor (DaemonError) -> Void) async {
    guard let mode = edit.restoreMode else { return }
    await setMode(mode, of: edit.message, base: edit.base, ignoringGone: true, request: request, failed: failed)
  }

  private func perform(_ body: ControlInput.RequestBody, request: Request) async -> DaemonError? {
    do {
      _ = try await request(body)
      return nil
    } catch .daemon(let error) {
      return error
    } catch {
      return nil
    }
  }

  /// Cancels the uploads of `dropped`, attachments the editor no longer holds.
  func cancelUploads(of dropped: [ComposerAttachment]) {
    for attachment in dropped { uploads.removeValue(forKey: attachment.id)?.cancel() }
  }
}
