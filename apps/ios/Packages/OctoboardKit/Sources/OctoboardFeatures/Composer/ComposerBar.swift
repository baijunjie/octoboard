import OctoboardClient
import OctoboardProtocol
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

#if os(iOS)
  import UIKit
#endif

/// The native composer below a session's terminal or conversation: a text field whose text goes to the session with
/// `send_message` (a slash command with `send_command` where the provider runs them), the files attached to the next
/// message with their upload progress, and Stop while the agent runs a turn. The daemon's refusal of the last send and
/// its notices about the session's messages show in place above the field.
///
/// To a daemon that keeps a composer queue (`docs/product/composer-queue.md`) a message goes onto the session's queue
/// instead, sent now or queued by the session's send mode, which When to send shows and sets for every client; the
/// queued messages are listed above the field (`QueuedMessageList`), one of them edited in the field with Save and
/// Cancel, and a note says when the agent waits for an answer in the terminal or the session has no process. A daemon
/// that predates the queue keeps the `send_message` composer, unlike the desktop, which offers no composer there: the
/// app had this composer before the queue, and a person connected to an older daemon must not lose the action.
struct ComposerBar: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Bindable var composer: SessionComposer
  /// The codes of notices something else on screen tells already (the card of an answer that did not go through).
  var hiddenNotices: Set<String> = []
  /// Whether the note that the agent waits for an answer in the terminal applies: in the conversation view, only while
  /// the prompt has no card to answer it in there.
  var waitingNoteApplies = true
  /// Whether the composer is in reach (no panel over it at narrow width): an announcement waits until it is.
  var reachable = true
  /// The height of the view the composer is in, within which the composer shares out its height (`ComposerBudget`): the
  /// notes and notices, the queue list and the lines the field grows to fit what is left once the view above keeps a
  /// strip, so the composer, as tall as it needs, stays on screen.
  var availableHeight: CGFloat = .infinity
  /// What the view above shows at its foot (an interrupted session's card), which the budget leaves it room for.
  var aboveHeight: CGFloat = 0
  /// Told the composer's least height (`ComposerBudget.least`) and whether its field has the keyboard as they change,
  /// and nothing of it as the composer goes, for the view above to fit its card (`SessionCardFitting`).
  var onFit: (ComposerFit) -> Void = { _ in }
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.dynamicTypeSize) var dynamicTypeSize
  @State private var stopping = false
  /// Whether the field has the keyboard, which the editor follows and tells.
  @State var focused = false
  /// Where the caret goes once a picked mention is in the field, in characters of its text.
  @State var caretRequest: Int?
  /// An image or file chip pressed, open in the file viewer over the composer.
  @State private var openedChip: OpenedChip?
  @AccessibilityFocusState private var accessibilityFocus: ComposerFocus?
  /// A queued message sent now or withdrawn from its row while VoiceOver focus was in it, until it leaves.
  @State private var handoff: QueueHandoff?
  /// What the field shows: a copy of the draft, put back to it while the draft is read-only (`SessionComposer.type`).
  /// It starts as the draft, so a draft shows from the first frame.
  @State var text: String
  /// The draft's undo history (`SessionComposer.histories`), handed to the field with the text it goes with.
  @State private var history: Int
  /// The composer's height, which the picker above it leaves the view's room beside (`pickerHeight`).
  @State var composerHeight: CGFloat = 0
  /// The side of an icon button, growing with Dynamic Type up to the 44 pt of a touch target, so the glyph stays inside
  /// it and the row of buttons leaves the field room.
  @ScaledMetric(relativeTo: .title2) private var scaledIconSide: CGFloat = 34
  /// The most the queue list grows to, growing with Dynamic Type within `availableHeight`.
  @ScaledMetric(relativeTo: .body) var queueHeight: CGFloat = 168
  /// A line of the field's text, which grows with Dynamic Type.
  @ScaledMetric(relativeTo: .body) var lineHeight: CGFloat = 22
  /// The least that shows a whole row of the queue list (its 44 pt buttons and their padding), growing with Dynamic
  /// Type, until a row is measured.
  @ScaledMetric(relativeTo: .body) var queueRowHeight: CGFloat = 56
  /// The least width the field keeps beside the buttons before they move under it: about fifteen characters a line.
  @ScaledMetric(relativeTo: .body) var minFieldWidth: CGFloat = 140
  /// The composer's parts as last measured, which the budget shares its height out from (`ComposerBar+Sizing.swift`).
  @State var sizes = Sizes()

  /// How long the toast of an edit kept as a new message waits once it may show: VoiceOver drops an announcement made
  /// within about 300 ms of a focus move, which an alert closing or the app becoming active causes; the desktop waits
  /// about 1.5 s.
  private static let editKeptDelay = Duration.seconds(1.5)

  init(
    client: DeviceClient, session: ControlOutput.Session, composer: SessionComposer, hiddenNotices: Set<String> = [],
    waitingNoteApplies: Bool = true, reachable: Bool = true, availableHeight: CGFloat = .infinity,
    aboveHeight: CGFloat = 0, onFit: @escaping (ComposerFit) -> Void = { _ in }
  ) {
    self.client = client
    self.session = session
    _composer = Bindable(composer)
    self.hiddenNotices = hiddenNotices
    self.waitingNoteApplies = waitingNoteApplies
    self.reachable = reachable
    self.availableHeight = availableHeight
    self.aboveHeight = aboveHeight
    self.onFit = onFit
    _text = State(initialValue: composer.draft)
    _history = State(initialValue: composer.histories)
  }

  private var iconSide: CGFloat { min(scaledIconSide, 44) }

  /// Whether a queue list or its count line shows.
  var queued: Bool {
    capabilities.queueOffered && !client.store.queue(session.id).isEmpty
  }

  /// Whether the notes and notices show.
  var noticesShown: Bool {
    note != nil || composer.refusal != nil || !composer.shownNotices(hiding: hiddenNotices).isEmpty
  }

  var capabilities: ComposerCapabilities {
    ComposerCapabilities.of(session, in: client.store)
  }

  /// The session's default send mode, nil for one this build does not know or a daemon without the queue.
  private var sendMode: ControlInput.SendMode? {
    capabilities.queueOffered ? SessionComposer.sendMode(of: session) : nil
  }

  /// The note on the session's state above the field, while one applies.
  private var note: String? {
    guard capabilities.queueOffered else { return nil }
    if session.status == .interrupted { return l.shared("composer.noProcess") }
    if waitingNoteShown { return l.shared("composer.waitingUser") }
    return nil
  }

  private var waitingNoteShown: Bool {
    capabilities.queueOffered && session.status == .waitingUser && waitingNoteApplies
  }

  /// What the waiting note's announcement follows: it is said as the note comes up for the session the composer
  /// shows while the composer is in reach, or as the composer comes back in reach with it up, never on a switch to
  /// another session that already waits.
  private struct WaitingState: Equatable {
    var session: String
    var heard: Bool
  }

  /// The queued messages' ids, which the hand-off of VoiceOver focus follows.
  private var queuedIDs: [String] {
    capabilities.queueOffered ? client.store.queue(session.id).map(\.id) : []
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if capabilities.queueOffered {
        let queue = client.store.queue(session.id)
        if !queue.isEmpty {
          if budget.showsQueue {
            QueuedMessageList(
              client: client, messages: queue, composer: composer, maxHeight: budget.queueHeight,
              focus: $accessibilityFocus, handoff: $handoff, contentHeight: $sizes.queueContent,
              rowHeight: $sizes.queueRow
            )
            .onDisappear { sizes.queueContent = nil }
          } else {
            // No room to list them (a phone on its side with the keyboard up): how many there are, until the
            // keyboard is lowered, by dragging the conversation or with Hide keyboard above it.
            Text(verbatim: l.app("composer.queuedCount", queue.count))
              .font(.footnote)
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity, alignment: .leading)
              .onChange(of: queue.count) { _, count in
                AccessibilityNotification.Announcement(l.app("composer.queuedCount", count)).post()
              }
          }
        }
      }
      if noticesShown {
        // Scrolling past their share, so a run of notices never pushes the field off screen.
        ScrollView {
          VStack(alignment: .leading, spacing: 6) {
            if let note {
              Label {
                Text(verbatim: note).frame(maxWidth: .infinity, alignment: .leading)
              } icon: {
                Image(systemName: "info.circle")
              }
              .font(.footnote)
              .foregroundStyle(.secondary)
            }
            if let refusal = composer.refusal {
              notice(l.sentence(refusal)) { composer.clearRefusal() }
            }
            ForEach(composer.shownNotices(hiding: hiddenNotices), id: \.code) { notice in
              self.notice(l.sentence(notice)) { composer.dismiss(code: notice.code) }
            }
          }
          .onGeometryChange(for: CGFloat.self) {
            $0.size.height
          } action: {
            sizes.noticesContent = $0
          }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: budget.noticesHeight)
        .onDisappear { sizes.noticesContent = nil }
      }
      if composer.editing != nil {
        Text(verbatim: l.shared("composer.editLabel"))
          .font(.caption.weight(.medium))
          .foregroundStyle(.secondary)
          .accessibilityHidden(true)
          .onGeometryChange(for: CGFloat.self) {
            $0.size.height
          } action: {
            sizes.editLabel = $0
          }
          .onDisappear { sizes.editLabel = 0 }
      }
      // One place for the field in either arrangement, so it keeps its identity, and the keyboard, as the buttons move
      // under it and back.
      let layout =
        stacked
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
        : AnyLayout(HStackLayout(alignment: .bottom, spacing: 8))
      layout {
        if !stacked {
          attachControl.measured { sizes.attach = $0 }
        }
        field
        if stacked {
          HStack(alignment: .center, spacing: 8) {
            attachControl
            Spacer(minLength: 0)
            actionButtons
          }
          .measured { sizes.under = $0 }
        } else {
          HStack(spacing: 8) { actionButtons }.measured { sizes.actions = $0 }
        }
        if composer.editing != nil {
          editButtons.measured { sizes.editButtons = $0 }
        }
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    // The picker floats over what is above the composer, its foot at the composer's top, so the composer's own height
    // and its share of the view do not change as it opens.
    .overlay(alignment: .top) {
      if composer.mentions.isOpen(sending: composer.sending) {
        MentionPickerView(
          picker: composer.mentions, options: mentionOptions, listsFiles: session.projectId != nil,
          maxHeight: pickerHeight, pick: pick, close: { composer.mentions.dismiss() }
        )
        .padding(.horizontal, 10)
        .alignmentGuide(.top) { $0[.bottom] }
      }
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      sizes.width = $0
    }
    // As tall as it needs, the view above (the message list, the terminal) taking the rest: a height shared out between
    // the two squeezed the growing field between line heights, and the layout never settled as its text wrapped (the
    // app froze under a conversation longer than the screen).
    .fixedSize(horizontal: false, vertical: true)
    .onGeometryChange(for: CGFloat.self) {
      $0.size.height
    } action: {
      composerHeight = $0
    }
    // Text written into the draft for the user to go on typing (a quote, an edit begun) brings the keyboard up; on the
    // container, which stays as the field moves between arrangements.
    .onChange(of: composer.focusRequests) { focused = true }
    // An edit another client or a newer daemon overtook is kept as a new message, which nothing the user did said: told
    // once, here or as the composer next shows (the toast announces itself as it appears), and only while the app is
    // active and no alert is up, so it is not lost behind a refused Save's alert or while the app is inactive, then
    // after `Self.editKeptDelay`; the wait is cancelled if the gate closes meanwhile.
    .task(id: composer.editKeptUntold && scenePhase == .active && !client.isShowingError) {
      guard composer.editKeptUntold && scenePhase == .active && !client.isShowingError else { return }
      do { try await Task.sleep(for: Self.editKeptDelay) } catch { return }
      composer.editKeptTold()
      toasts?.show(kind: "edit-kept-as-new", l.shared("composer.editKeptAsNew"))
    }
    .onChange(of: ComposerFit(least: least, keyboard: focused), initial: true) { _, fit in onFit(fit) }
    .onDisappear {
      onFit(ComposerFit())
      composer.mentions.close()
    }
    // A new connection asks again for what the open picker lists.
    .onChange(of: client.store.snapshots) {
      composer.mentions.reconnected(project: session.projectId, browse: browse, request: request)
    }
    .sheet(item: $openedChip) { chip in
      NavigationStack {
        FileViewerScreen(client: client, target: chip.target)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button(l.shared("common.close")) { openedChip = nil }
            }
          }
      }
      // Keyboard focus goes back to the field as the viewer closes, where the field had it as the chip was opened.
      .onDisappear { if chip.refocus { focused = true } }
    }
    .onChange(of: queuedIDs) { _, ids in handOff(ids) }
    // Focus moved out of the row the hand-off was for, to anything but that row's message leaving with it: nothing to
    // hand on from there any more (`QueueHandoff.stands`).
    .onChange(of: accessibilityFocus) { _, focus in
      if let gone = handoff, !gone.stands(focusRow: focus?.row, queued: queuedIDs) { handoff = nil }
    }
    // The field mirrors the draft whenever the draft changes otherwise (a quote, an edit begun or ended, a send), and
    // its undo history, set together so the field takes a text to write afresh as one.
    .onChange(of: composer.draft, initial: true) { _, draft in
      if text != draft { text = draft }
      history = composer.histories
    }
    .onChange(of: composer.histories) { _, histories in history = histories }
    // Said once as the session starts waiting under the open composer, as the desktop's note is.
    .onChange(of: WaitingState(session: session.id, heard: waitingNoteShown && reachable)) { old, new in
      guard new.heard, !old.heard, old.session == new.session else { return }
      AccessibilityNotification.Announcement(l.shared("composer.waitingUser")).post()
    }
    // A refused send stays in place above the field, and is said once as it appears.
    .onChange(of: composer.refusal) { _, refusal in
      if let refusal { AccessibilityNotification.Announcement(l.sentence(refusal)).post() }
    }
  }

  private var attachControl: some View {
    ComposerAttachControl(
      capabilities: capabilities, attachImage: attachImage, attachFile: attachFile,
      unreadableImage: { failed(SessionComposer.unreadable(Self.imageName(nil))) })
  }

  private var field: some View {
    ComposerEditor(
      draft: $text, attachments: composer.attachments,
      placeholder: composer.editing == nil ? l.app("composer.placeholder") : l.shared("composer.editLabel"),
      name: composer.editing == nil ? l.app("composer.label") : l.shared("composer.editLabel"),
      maxLines: budget.fieldLines, history: history, focused: $focused, caretRequest: $caretRequest,
      sessionTitle: { id in client.store.sessions[id].map(SessionFormat.title) },
      uploadStatus: uploadStatus,
      onCaret: syncMentions, onReturn: pickFirst, onOpen: open,
      onRemove: { composer.remove($0) },
      onCopy: { [client, session] draft in
        ComposerClip.of(draft, attachments: composer.attachments, device: client.id, host: session.hostId)
      },
      onPaste: { [client, session] clip in
        composer.adopt(clip, device: client.id, host: session.hostId, capabilities: capabilities)
      },
      readOnly: composer.sending,
      onPlacer: { composer.placer = $0 }
    )
    .padding(.horizontal, 12)
    .padding(.vertical, fieldPadding)
    // Never shorter than the 44 pt buttons beside it, whatever the text's own line height: a shorter field sat lower
    // than their icons.
    .frame(minHeight: touchTargetSide)
    .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: touchTargetSide / 2))
    .accessibilityFocused($accessibilityFocus, equals: .field)
    // Typing writes to the draft, except while a message is on its way: the field stays enabled, so the keyboard
    // stays, and shows the draft again.
    .onChange(of: text) { _, typed in
      let shown = composer.type(typed)
      if shown != typed { text = shown }
    }
    .onChange(of: composer.draft) { composer.clearRefusal() }
  }

  /// How an attachment still on its way stands, as VoiceOver reads it after its chip's name; nil once it has arrived.
  private func uploadStatus(_ attachment: ComposerAttachment) -> String? {
    switch attachment.state {
    case .waiting: l.app("composer.attachment.waiting")
    case .uploading:
      l.app(
        "composer.attachment.progress",
        attachment.fraction.formatted(.percent.precision(.fractionLength(0)).locale(l.locale)))
    case .ready: nil
    }
  }

  /// Opens a pressed image or file chip in the file viewer, read from the daemon's host by its path as a terminal's path
  /// link is.
  private func open(_ attachment: ComposerAttachment) {
    guard let path = attachment.path else { return }
    openedChip = OpenedChip(
      target: FileTarget(project: session.projectId ?? "", path: path, linkedPath: path), refocus: focused)
  }

  /// Hide keyboard while the field has the keyboard; Stop while the agent runs a turn; When to send and Send, unless a
  /// queued message is edited (`editButtons`).
  @ViewBuilder private var actionButtons: some View {
    if focused {
      // Lowers the keyboard without a drag, for VoiceOver and Switch Control too, from either view: it gives the
      // composer back its room (its queued messages, where only their count fitted beside the keyboard). In the row,
      // not on a bar over the keyboard, which iOS draws floating over the composer's buttons. VoiceOver focus goes to
      // the field, as the button goes with the keyboard.
      Button {
        focused = false
        accessibilityFocus = .field
      } label: {
        glyph("keyboard.chevron.compact.down", font: .title3)
      }
      .accessibilityLabel(Text(verbatim: l.app("terminal.key.hideKeyboard")))
    }
    if client.store.statuses.shown(session) == .working {
      Button(action: stop) {
        glyph("stop.circle.fill", font: .title2)
      }
      .disabled(stopping)
      .tint(.red)
      .accessibilityLabel(Text(verbatim: l.app("composer.stop")))
    }
    if composer.editing == nil {
      if capabilities.queueOffered { sendModeMenu }
      Button(action: send) {
        glyph(sendSymbol, font: .title2)
      }
      .disabled(!composer.canSend || !client.isConnected)
      .accessibilityLabel(Text(verbatim: sendLabel))
    }
  }

  /// Cancel and Save while a queued message is edited, on a trailing row of their own, so the row above keeps room for
  /// the attach control and Stop at any text size. Words, as the desktop's are: an icon here would read as the queued
  /// rows' Withdraw right above it.
  ///
  /// Side by side where they fit, else one above the other, trailing; Save, the primary, comes last either way.
  private var editButtons: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) {
        Spacer(minLength: 0)
        cancelButton
        saveButton
      }
      VStack(alignment: .trailing, spacing: 8) {
        cancelButton
        saveButton
      }
      .frame(maxWidth: .infinity, alignment: .trailing)
    }
    // The large control size reaches the 44 pt of a touch target without drawing the buttons taller than it.
    .controlSize(.large)
    .frame(maxWidth: .infinity)
  }

  private var cancelButton: some View {
    Button(action: cancelEdit) {
      Text(verbatim: l.shared("common.cancel"))
    }
    .buttonStyle(.bordered)
    .disabled(composer.sending || !client.isConnected)
  }

  private var saveButton: some View {
    Button(action: save) {
      Text(verbatim: l.shared("composer.save")).pendingLabel(composer.sending)
    }
    .buttonStyle(.borderedProminent)
    .disabled(!composer.canSend || !client.isConnected)
  }

  /// Moves VoiceOver focus on from a queued message's row that left after its Send now or Withdraw (`QueueHandoff`):
  /// to the Withdraw of the row now in its place, else of the row before it, else to the field. A hand-off still
  /// recorded here stands: focus moving anywhere outside the row dropped it (the focus `onChange` above). A nil
  /// `AccessibilityFocusState` means focus is on something unbound (the conversation, the bar), not that it left the
  /// screen: so only a nil that comes as the message leaves counts as focus going with its row.
  private func handOff(_ ids: [String]) {
    guard let gone = handoff, let target = gone.target(after: ids) else { return }
    handoff = nil
    // Checked again here, so `target` is used only while the hand-off stands.
    guard gone.stands(focusRow: accessibilityFocus?.row, queued: ids) else { return }
    switch target {
    case .withdraw(let id): accessibilityFocus = .withdraw(id)
    case .field: accessibilityFocus = .field
    }
  }

  /// An action button's glyph, its size capped with the button's side.
  private func glyph(_ systemImage: String, font: Font) -> some View {
    Image(systemName: systemImage).font(font).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .frame(width: iconSide, height: iconSide)
      .frame(minWidth: 44, minHeight: 44)
      .contentShape(Rectangle())
  }

  /// The send button's symbol: sending at once, or adding to the queue, whose mode the menu beside it shows.
  private var sendSymbol: String {
    switch sendMode {
    case .whenIdle, .manual: "arrow.down.to.line.circle.fill"
    default: "arrow.up.circle.fill"
    }
  }

  /// Send for Send now, Add to queue for When idle and Manual.
  private var sendLabel: String {
    switch sendMode {
    case .whenIdle, .manual: l.shared("composer.queue")
    default: l.app("composer.send")
    }
  }

  /// The modes When to send offers, in the desktop's order, with each one's name and symbol.
  private static let sendModes = [
    SendModeChoice(mode: .now, key: "composer.mode.now", symbol: "paperplane"),
    SendModeChoice(mode: .whenIdle, key: "composer.mode.when_idle", symbol: "clock"),
    SendModeChoice(mode: .manual, key: "composer.mode.manual", symbol: "hand.raised"),
  ]

  private struct SendModeChoice {
    let mode: ControlInput.SendMode
    let key: String
    let symbol: String
  }

  /// When to send: the session's default send mode, which every client shows; a mode this build does not know shows as
  /// none chosen.
  private var sendModeMenu: some View {
    let current = Self.sendModes.first { $0.mode == sendMode }
    return Menu {
      Picker(
        selection: Binding(get: { sendMode }, set: { if let mode = $0 { setSendMode(mode) } })
      ) {
        ForEach(Self.sendModes, id: \.mode) { choice in
          Label(l.shared(choice.key), systemImage: choice.symbol).tag(Optional(choice.mode))
        }
      } label: {
        Text(verbatim: l.shared("composer.mode.label"))
      }
    } label: {
      glyph(current?.symbol ?? "questionmark.circle", font: .title3)
    }
    .disabled(!client.isConnected)
    .accessibilityLabel(Text(verbatim: l.shared("composer.mode.label")))
    .accessibilityValue(Text(verbatim: current.map { l.shared($0.key) } ?? ""))
  }

  private func notice(_ text: String, dismiss: @escaping () -> Void) -> some View {
    HStack(alignment: .top, spacing: 6) {
      Image(systemName: "exclamationmark.circle").foregroundStyle(.orange)
      Text(verbatim: text).font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
      Button(action: dismiss) {
        // Drawn small, reached over a 44 pt area that does not make the notice taller.
        Image(systemName: "xmark").font(.caption2.weight(.semibold))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.vertical, -15)
      .padding(.horizontal, -12)
      .foregroundStyle(.secondary)
      .accessibilityLabel(Text(verbatim: l.app("composer.dismissNotice")))
    }
    .padding(8)
    .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
    .accessibilityElement(children: .combine)
  }

  var request: SessionComposer.Request {
    let client = client
    return { body throws(RequestError) in try await client.request(body) }
  }

  private func failed(_ error: DaemonError) {
    client.report(error, title: l.shared("terminal.dropFileFailedTitle"))
  }

  /// Attaches an image from the photo library, the camera or the clipboard, one in a format the daemon does not take
  /// converted first (`ImageConversion`) on either route, so that its name says what it holds. An image that cannot be
  /// read is told.
  private func attachImage(_ data: Data, converting: ImageConversion) {
    guard let prepared = ImageConversion.prepared(data, converting: converting) else {
      failed(SessionComposer.unreadable(Self.imageName(nil)))
      return
    }
    let format = PastedImage.format(of: prepared)
    composer.attach(
      DataAttachmentSource(prepared), name: Self.imageName(format), imageFormat: format, capabilities: capabilities,
      request: request, failed: failed)
  }

  /// The name an image without one is attached under, with the extension of its format where it has one.
  static func imageName(_ format: PastedImage.Format?) -> String {
    let base = "image-\(Int(Date().timeIntervalSince1970))"
    return format.map { "\(base).\(fileExtension($0))" } ?? base
  }

  /// Attaches a file picked from Files: an image the daemon takes as it is goes as an image where it can, anything
  /// else as a file.
  private func attachFile(_ url: URL) {
    let name = url.lastPathComponent
    let source: FileAttachmentSource
    do {
      source = try FileAttachmentSource(url: url)
    } catch {
      failed(SessionComposer.unreadable(name))
      return
    }
    let head = (try? source.read(offset: 0, count: 12)) ?? Data()
    composer.attach(
      source, name: name, imageFormat: PastedImage.format(of: head), capabilities: capabilities, request: request,
      failed: failed)
  }

  private static func fileExtension(_ format: PastedImage.Format) -> String {
    switch format {
    case .png: "png"
    case .jpeg: "jpg"
    case .gif: "gif"
    case .webp: "webp"
    }
  }

  private func send() {
    let capabilities = capabilities
    let mode = sendMode
    Task {
      await composer.send(capabilities: capabilities, mode: mode, request: request, failed: changeFailed)
    }
  }

  /// Saves the edit; once it ends, VoiceOver focus goes to the field, as Save is gone.
  private func save() {
    let capabilities = capabilities
    Task {
      await composer.saveEdit(capabilities: capabilities, request: request, failed: changeFailed)
      if composer.editing == nil { accessibilityFocus = .field }
    }
  }

  private func cancelEdit() {
    accessibilityFocus = .field
    Task {
      await composer.endEdit(request: request, failed: changeFailed)
    }
  }

  private func setSendMode(_ mode: ControlInput.SendMode) {
    Task {
      if let error = await composer.setSendMode(mode, request: request) {
        client.report(error, title: l.shared("composer.modeFailedTitle"))
      }
    }
  }

  private func changeFailed(_ error: DaemonError) {
    client.report(error, title: l.shared("queue.changeFailedTitle"))
  }

  private func stop() {
    stopping = true
    Task {
      defer { stopping = false }
      do {
        let reply = try await client.request(.interruptSession(.init(session: session.id)))
        if case .sessionInterrupted(let interrupted) = reply, !interrupted.note.isEmpty {
          toasts?.show(Toast(kind: "session-interrupted", message: interrupted.note, session: session.id))
        }
      } catch RequestError.daemon(let error) {
        client.report(error, title: l.app("composer.stopFailedTitle"))
      } catch {}
    }
  }
}

/// The composer's attach control, the one place what can be attached is offered: a menu of the photo library, the
/// camera and Files, and the system's paste button for an image on the clipboard, which the system enables only while
/// the clipboard holds one, without reading it. What the session cannot take is left out: images where neither its
/// agent takes them nor its daemon takes files, Files where its daemon takes no files.
struct ComposerAttachControl: View {
  let capabilities: ComposerCapabilities
  /// Takes an image, with how to convert one in a format the daemon does not take.
  var attachImage: (Data, ImageConversion) -> Void
  /// Takes a file picked from Files.
  var attachFile: (URL) -> Void
  /// Told of an image picked, pasted or taken whose bytes could not be loaded.
  var unreadableImage: () -> Void
  @Environment(\.localizer) private var l
  @ScaledMetric(relativeTo: .title3) private var iconSide: CGFloat = 34
  @State private var picked: [PhotosPickerItem] = []
  @State private var choosingPhotos = false
  @State private var choosingFiles = false
  @State private var takingPhoto = false

  private var cameraAvailable: Bool {
    #if os(iOS)
      UIImagePickerController.isSourceTypeAvailable(.camera)
    #else
      false
    #endif
  }

  var body: some View {
    if capabilities.canAttachImages || capabilities.canAttachFiles {
      HStack(spacing: 4) {
        menu
        #if os(iOS)
          if capabilities.canAttachImages {
            PasteButton(supportedContentTypes: [.image]) { providers in
              guard let provider = providers.first else { return }
              _ = provider.loadDataRepresentation(for: .image) { data, _ in
                Task { @MainActor in
                  if let data { attachImage(data, .png) } else { unreadableImage() }
                }
              }
            }
            .labelStyle(.iconOnly)
            .buttonBorderShape(.circle)
            .controlSize(.large)
          }
        #endif
      }
      .photosPicker(
        isPresented: $choosingPhotos, selection: $picked, maxSelectionCount: AttachmentRoute.maxImagesPerMessage,
        matching: .images, preferredItemEncoding: .compatible
      )
      .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) {
        result in
        guard case .success(let urls) = result else { return }
        for url in urls { attachFile(url) }
      }
      #if os(iOS)
        .fullScreenCover(isPresented: $takingPhoto) {
          CameraPicker(onPhoto: { data in attachImage(data, .jpeg) }, onUnreadable: unreadableImage)
          .ignoresSafeArea()
        }
      #endif
      .onChange(of: picked) {
        let items = picked
        guard !items.isEmpty else { return }
        picked = []
        Task {
          for item in items {
            if let data = try? await item.loadTransferable(type: Data.self) {
              attachImage(data, .jpeg)
            } else {
              unreadableImage()
            }
          }
        }
      }
    }
  }

  private var menu: some View {
    Menu {
      if capabilities.canAttachImages {
        Button {
          choosingPhotos = true
        } label: {
          Label(l.app("composer.attach.photoLibrary"), systemImage: "photo.on.rectangle")
        }
        if cameraAvailable {
          Button {
            takingPhoto = true
          } label: {
            Label(l.app("composer.attach.camera"), systemImage: "camera")
          }
        }
      }
      if capabilities.canAttachFiles {
        Button {
          choosingFiles = true
        } label: {
          Label(l.app("composer.attach.files"), systemImage: "folder")
        }
      }
    } label: {
      Image(systemName: "plus.circle").font(.title3).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .frame(width: min(iconSide, 44), height: min(iconSide, 44))
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }
    .accessibilityLabel(Text(verbatim: l.app("composer.attach")))
  }
}

#if os(iOS)
  /// The system camera, taking one photo, handed over as JPEG; a photo that cannot be encoded is told.
  struct CameraPicker: UIViewControllerRepresentable {
    var onPhoto: (Data) -> Void
    var onUnreadable: () -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
      let picker = UIImagePickerController()
      picker.sourceType = .camera
      picker.delegate = context.coordinator
      return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
      let parent: CameraPicker

      init(_ parent: CameraPicker) {
        self.parent = parent
      }

      func imagePickerController(
        _ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
      ) {
        if let image = info[.originalImage] as? UIImage, let data = image.jpegData(compressionQuality: 0.9) {
          parent.onPhoto(data)
        } else {
          parent.onUnreadable()
        }
        parent.dismiss()
      }

      func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        parent.dismiss()
      }
    }
  }
#endif

/// An image or file chip open in the file viewer.
private struct OpenedChip: Identifiable {
  let id = UUID()
  var target: FileTarget
  /// Whether the field had keyboard focus as the chip was opened, which it gets back as the viewer closes.
  var refocus: Bool
}

extension View {
  /// Hands this view's height to `action` as it changes, and zero as the view goes.
  fileprivate func measured(_ action: @escaping (CGFloat) -> Void) -> some View {
    onGeometryChange(for: CGFloat.self) {
      $0.size.height
    } action: {
      action($0)
    }
    .onDisappear { action(0) }
  }
}
