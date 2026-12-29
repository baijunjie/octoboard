import OctoboardClient
import OctoboardProtocol
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

#if os(iOS)
  import UIKit

  private let composerToolContrast = Color(uiColor: .systemBackground)
  private let composerBackground = TerminalPalette.surface
#else
  private let composerToolContrast = Color(nsColor: .textBackgroundColor)
#endif

/// The native composer below a session's terminal or conversation: a text field whose text goes to the session with
/// `send_message` (a slash command with `send_command` where the provider runs them), the files attached to the next
/// message with their upload progress, and Stop while the agent runs a turn. The daemon's refusal of the last send and
/// its notices about the session's messages show in place above the field, except one that hands back text to copy, which
/// is an alert (`DeviceTerminals.handle`).
///
/// To a daemon that keeps a composer queue (`docs/product/composer-queue.md`) a message goes onto the session's queue
/// instead, sent now or queued by the session's send mode, which When to send shows and sets for every client; the
/// queue count opens a sheet (`QueuedMessageList`), where Edit loads a message into the field with Save and
/// Cancel, and a note says when the session has no process. VoiceOver announces a prompt in the terminal. A daemon
/// that predates the queue keeps the `send_message` composer, unlike the desktop, which offers no composer there: the
/// app had this composer before the queue, and a person connected to an older daemon must not lose the action.
struct ComposerBar: View {
  @State private var quoted: SessionComposer?
  let client: DeviceClient
  let session: ControlOutput.Session
  @Bindable var composer: SessionComposer
  /// Whether the composer is in reach (no panel over it at narrow width): an announcement waits until it is.
  var reachable = true
  /// The height of the view the composer is in, within which the composer shares out its height (`ComposerBudget`): the
  /// notes and notices, the toolbar and the lines the field grows to fit what is left once the view above keeps a
  /// strip, so the composer, as tall as it needs, stays on screen.
  var availableHeight: CGFloat = .infinity
  /// What the view above shows at its foot (an interrupted session's card), which the budget leaves it room for.
  var aboveHeight: CGFloat = 0
  /// Told the composer's least height (`ComposerBudget.least`) and whether its field has the keyboard as they change,
  /// and nothing of it as the composer goes, for the view above to fit its card (`SessionCardFitting`).
  var onFit: (ComposerFit) -> Void = { _ in }
  var dismissTerminalKeyboard: (() -> Void)?
  @Environment(\.localizer) var l
  @Environment(\.toasts) private var toasts
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.terminalShortcutToggle) var terminalShortcutToggle
  @Environment(\.shortcutsNeedKeyboardSpace) private var shortcutsNeedKeyboardSpace
  @State private var stopping = false
  @State private var changingMode = false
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
  /// A line of the field's text, which grows with Dynamic Type.
  @ScaledMetric(relativeTo: .body) var lineHeight: CGFloat = 22
  /// The composer's parts as last measured, which the budget shares its height out from (`ComposerBar+Sizing.swift`).
  @State var sizes = Sizes()

  /// How long the toast of an edit kept as a new message waits once it may show: VoiceOver drops an announcement made
  /// within about 300 ms of a focus move, which an alert closing or the app becoming active causes; the desktop waits
  /// about 1.5 s.
  private static let editKeptDelay = Duration.seconds(1.5)

  init(
    client: DeviceClient, session: ControlOutput.Session, composer: SessionComposer,
    reachable: Bool = true, availableHeight: CGFloat = .infinity,
    aboveHeight: CGFloat = 0, onFit: @escaping (ComposerFit) -> Void = { _ in },
    dismissTerminalKeyboard: (() -> Void)? = nil
  ) {
    self.client = client
    self.session = session
    _composer = Bindable(composer)
    self.reachable = reachable
    self.availableHeight = availableHeight
    self.aboveHeight = aboveHeight
    self.onFit = onFit
    self.dismissTerminalKeyboard = dismissTerminalKeyboard
    _text = State(initialValue: composer.draft)
    _history = State(initialValue: composer.histories)
  }

  /// Whether the queue button shows.
  var queued: Bool {
    capabilities.queueOffered && !client.store.queue(session.id).isEmpty
  }

  /// Whether the notes and notices show.
  var noticesShown: Bool {
    note != nil || composer.refusal != nil || !composer.shownNotices.isEmpty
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
    return nil
  }

  private var waitingForAnswer: Bool {
    capabilities.queueOffered && session.agentStatus == .waitingUser
  }

  /// Announce a new prompt or one that becomes reachable again within the same session.
  private struct WaitingState: Equatable {
    var session: String
    var heard: Bool
  }

  private var queuedIDs: [String] {
    capabilities.queueOffered ? QueueRows.inWriteOrder(client.store.queue(session.id)).map(\.id) : []
  }

  @State private var showingUsage = false
  @State private var showingQueue = false
  @State private var focusAfterQueue = false

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if noticesShown && !tight { notices }
      if composer.editing != nil && !tight {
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
          .padding(.horizontal, 8)
      }
      ComposerCard(
        lineHeight: lineHeight, tight: tight, scrollTools: !tight, attach: attachControl, focused: focused,
        dismissTerminalKeyboard: dismissTerminalKeyboard,
        dismissEditor: {
          focused = false
          accessibilityFocus = .field
        }, pastedImage: pastedImage
      ) {
        field
      } trailing: {
        if tight && noticesShown {
          notices.padding(.horizontal, 6).frame(height: touchTargetSide)
        } else if tight {
          Spacer(minLength: 0)
        }
        actionButtons
      }
      .padding(.horizontal, 8)
    }
    .padding(.vertical, verticalPadding)
    #if os(iOS)
      .background(Color(uiColor: composerBackground), ignoresSafeAreaEdges: [.bottom, .horizontal])
    #endif
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      sizes.width = $0
    }
    // As tall as it needs, the view above (the message list, the terminal) taking the rest: a height shared out between
    // the two squeezed the growing field between line heights, and the layout never settled as its text wrapped (the
    // app froze under a conversation longer than the screen).
    .fixedSize(horizontal: false, vertical: true)
    // Text written into the draft for the user to go on typing (a quote, an edit begun) brings the keyboard up.
    .onChange(of: reachable && composer.viewerFocusPending, initial: true) { _, requested in
      guard requested else { return }
      composer.viewerFocusPending = false
      caretRequest = composer.draft.count
      focused = true
    }
    .onChange(of: composer.focusRequests) {
      if showingQueue {
        focusAfterQueue = true
        showingQueue = false
      } else {
        focused = true
      }
    }
    .onChange(of: terminalShortcutToggle?.wrappedValue) {
      if terminalShortcutToggle?.wrappedValue == true && shortcutsNeedKeyboardSpace { focused = false }
    }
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
    .onDisappear { onFit(ComposerFit()) }
    .toastSheet(
      isPresented: $showingQueue,
      onDismiss: {
        handoff = nil
        if focusAfterQueue { focused = true }
        focusAfterQueue = false
        if !queued { accessibilityFocus = .field }
      }
    ) {
      QueuedMessageList(client: client, composer: composer, focus: $accessibilityFocus, handoff: $handoff)
    }
    .toastSheet(isPresented: $showingUsage) {
      NavigationStack {
        AccountAccessScreen(client: client, mode: .usage(agent: session.agent, session: session.id)) {
          showingUsage && client.isConnected
        }
        .navigationTitle(l.shared("rail.quota"))
        .navigationBarTitleDisplayModeInline()
        .transparentNavigationBar()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            CloseButton { showingUsage = false }
          }
        }
      }
    }
    .onChange(of: session.id) {
      showingUsage = false
      showingQueue = false
      focusAfterQueue = false
    }
    .onChange(of: queued) { if !queued { showingQueue = false } }
    .toastSheet(
      item: $openedChip,
      onDismiss: {
        quoted?.viewerFocusPending = true
        quoted = nil
      }
    ) { chip in
      NavigationStack {
        FileViewerScreen(client: client, target: chip.target)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              CloseButton { openedChip = nil }
            }
          }
      }
      .viewerSelection(client: client, project: session.projectId) { composer in
        quoted = composer
        openedChip = nil
      }
      // Keyboard focus goes back to the field as the viewer closes, where the field had it as the chip was opened.
      .onDisappear { if chip.refocus { focused = true } }
    }
    .modifier(QueueFocusHandoff(handoff: $handoff, focus: $accessibilityFocus, queued: { queuedIDs }))
    // The field mirrors the draft whenever the draft changes otherwise (a quote, an edit begun or ended, a send), and
    // its undo history, set together so the field takes a text to write afresh as one.
    .onChange(of: composer.draft, initial: true) { _, draft in
      if text != draft { text = draft }
      history = composer.histories
    }
    .onChange(of: composer.histories) { _, histories in history = histories }
    // Said once as the session starts waiting under the open composer, as on the desktop.
    .onChange(of: WaitingState(session: session.id, heard: waitingForAnswer && reachable)) { old, new in
      guard new.heard, !old.heard, old.session == new.session else { return }
      AccessibilityNotification.Announcement(l.shared("composer.waitingUser")).post()
    }
    // A refused send stays in place above the field, and is said once as it appears.
    .onChange(of: composer.refusal) { _, refusal in
      if let refusal { AccessibilityNotification.Announcement(l.sentence(refusal)).post() }
    }
  }

  private var notices: some View {
    // Scrolling past their share, so a run of notices never pushes the field off screen.
    ScrollView {
      VStack(alignment: .leading, spacing: 6) {
        if let note {
          Label {
            Text(verbatim: note).frame(maxWidth: .infinity, alignment: .leading)
          } icon: {
            LucideIcon.info.view(size: 16)
          }
          .labelStyle(.compactInline)
          .padding(.horizontal, tight ? 0 : 8)
          .font(.footnote)
          .foregroundStyle(.secondary)
        }
        if let refusal = composer.refusal {
          notice(l.sentence(refusal)) { composer.clearRefusal() }
        }
        ForEach(composer.shownNotices, id: \.code) { notice in
          self.notice(l.sentence(notice)) { composer.dismiss(code: notice.code) }
        }
      }
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        sizes.noticesContent = $0
      }
    }
    .scrollEdgeFade()
    .scrollBounceBehavior(.basedOnSize)
    .frame(maxHeight: tight ? touchTargetSide : budget.noticesHeight)
    .onDisappear { sizes.noticesContent = nil }
  }

  private func queueCount(_ count: Int) -> some View {
    let title = l.app("composer.queuedCount", count)
    let failed = client.store.queue(session.id).filter { $0.failure != nil }.count
    return Button {
      focused = false
      dismissTerminalKeyboard?()
      showingQueue = true
    } label: {
      composerToolGlyph(composerIcon(.messageCircleText))
        .overlay(alignment: .topTrailing) {
          Text(verbatim: l.countBadge(count))
            .font(.system(size: 10, weight: .bold).monospacedDigit())
            .foregroundStyle(failed > 0 ? Color.black : composerToolContrast)
            .fixedSize()
            .padding(.horizontal, 3)
            .frame(minWidth: 16, minHeight: 16)
            .background(failed > 0 ? Color.orange : Color.accentColor, in: Capsule())
        }
        .dynamicTypeSize(.large)
    }
    .accessibilityLabel(Text(verbatim: title))
    .accessibilityValue(Text(verbatim: failed > 0 ? l.shared("queue.failedCount", failed) : ""))
    .onChange(of: count) { AccessibilityNotification.Announcement(title).post() }
  }

  private var attachControl: ComposerAttachControl {
    ComposerAttachControl(
      capabilities: capabilities, attachImage: attachImage, attachFile: attachFile,
      attachLibraryItem: { item in
        composer.attachLibraryItem(item, capabilities: capabilities, request: request, failed: failed)
      },
      unreadableImage: { failed(SessionComposer.unreadable(Self.imageName(nil))) })
  }

  private var placeholder: String {
    if composer.editing != nil { return l.shared("composer.editLabel") }
    return l.shared("composer.placeholder")
  }

  // Publish the draft before the editor reports its caret. A later onChange can make a new
  // mention look stale while the field already contains its trigger.
  private var editorDraft: Binding<String> {
    Binding(
      get: { text },
      set: { typed in
        text = typed
        _ = composer.type(typed)
      })
  }

  private var field: some View {
    ComposerEditor(
      draft: editorDraft, attachments: composer.attachments,
      placeholder: placeholder,
      name: composer.editing == nil ? l.app("composer.label") : l.shared("composer.editLabel"),
      maxLines: budget.fieldLines, history: history, focused: $focused, caretRequest: $caretRequest,
      sessionTitle: { id in client.store.sessions[id].map(SessionFormat.title) },
      uploadStatus: uploadStatus,
      onOpen: open,
      onRemove: { composer.remove($0) },
      onCopy: { [client, session] draft in
        ComposerClip.of(draft, attachments: composer.attachments, device: client.id, host: session.hostId)
      },
      onPaste: { [client, session] clip in
        composer.adopt(clip, device: client.id, host: session.hostId, capabilities: capabilities)
      },
      onPasteImage: capabilities.canAttachImages ? pastedImage : nil, readOnly: composer.sending,
      onPlacer: { composer.placer = $0 }, client: client, session: session, composer: composer
    )
    .accessibilityFocused($accessibilityFocus, equals: .field)
    // Keep the keyboard while sending, but roll back edits rejected by the read-only composer.
    .onChange(of: text) { _, typed in
      if composer.sending, typed != composer.draft { text = composer.draft }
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

  @ViewBuilder private var actionButtons: some View {
    let editing = composer.editing != nil
    ComposerUsageButton(store: client.store, agent: session.agent, account: session.accountId) {
      focused = false
      dismissTerminalKeyboard?()
      showingUsage = true
    }
    if session.agentStatus == .working && !SessionStatuses.holdsPendingLink(session)
      && !client.store.statuses.showsSwitching(session)
    {
      stopButton
    }
    if queued { queueCount(client.store.queue(session.id).count) }
    if !editing && capabilities.queueOffered { sendModeMenu }
    if editing {
      cancelButton
      Button(action: save) {
        primaryGlyph(LucideIcon.check.view().pendingLabel(composer.sending).foregroundStyle(composerToolContrast))
      }
      .buttonStyle(ComposerActionStyle())
      .disabled(!composer.canSend || !client.isConnected)
      .accessibilityLabel(Text(verbatim: l.shared("composer.save")))
    } else {
      Button(action: send) {
        primaryGlyph(sendSymbol.view())
      }
      .buttonStyle(ComposerActionStyle())
      .disabled(changingMode || !composer.canSend || !client.isConnected)
      .accessibilityLabel(Text(verbatim: sendLabel))
      .accessibilityHint(Text(verbatim: l.shared("composer.waitingUser")), isEnabled: waitingForAnswer)
    }
  }

  private var stopButton: some View {
    Button(action: stop) {
      composerToolGlyph(composerIcon(.circleStop))
    }
    .buttonStyle(ComposerActionStyle())
    .disabled(stopping || !client.isConnected)
    .accessibilityLabel(Text(verbatim: l.app("composer.stop")))
  }

  private var cancelButton: some View {
    Button(action: cancelEdit) {
      composerToolGlyph(composerIcon(.x))
    }
    .accessibilityLabel(Text(verbatim: l.shared("common.cancel")))
    .disabled(composer.sending || !client.isConnected)
  }

  private func primaryGlyph(_ icon: some View) -> some View {
    composerGlyph(
      icon.foregroundStyle(.background)
        .frame(width: 32, height: 32)
        .background(.tint, in: Circle())
    )
  }

  /// The send button's symbol: sending at once, or adding to the queue, whose mode the menu below shows.
  private var sendSymbol: LucideIcon {
    switch sendMode {
    case .whenIdle, .manual: .listPlus
    default: .arrowUp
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
    SendModeChoice(mode: .now, key: "composer.mode.now", symbol: .zap),
    SendModeChoice(mode: .whenIdle, key: "composer.mode.when_idle", symbol: .clock),
    SendModeChoice(mode: .manual, key: "composer.mode.manual", symbol: .mousePointerClick),
  ]

  private struct SendModeChoice {
    let mode: ControlInput.SendMode
    let key: String
    let symbol: LucideIcon
  }

  private struct ShownModes: Equatable {
    var chosen: ControlInput.SendMode?
    var language: String
  }

  /// When to send: the session's default send mode, which every client shows; a mode this build does not know shows as
  /// none chosen.
  private var sendModeMenu: some View {
    let shown = ShownModes(chosen: sendMode, language: l.language)
    let current = Self.sendModes.first { $0.mode == shown.chosen }
    return Menu {
      SteadyMenuItems(shown: shown, actions: setSendMode) { latest in
        Picker(
          selection: Binding(get: { shown.chosen }, set: { if let mode = $0 { latest.value(mode) } })
        ) {
          ForEach(Self.sendModes, id: \.mode) { choice in
            Label(l.shared(choice.key), lucide: choice.symbol).tag(Optional(choice.mode))
          }
        } label: {
          Text(verbatim: l.shared("composer.mode.label"))
        }
      }
    } label: {
      composerToolGlyph(composerIcon(current?.symbol ?? .circleQuestionMark))
    }
    .menuOrder(.fixed)
    .disabled(changingMode || !client.isConnected)
    .accessibilityLabel(Text(verbatim: l.shared("composer.mode.label")))
    .accessibilityValue(Text(verbatim: current.map { l.shared($0.key) } ?? ""))
  }

  private func notice(_ text: String, dismiss: @escaping () -> Void) -> some View {
    SessionWarning<EmptyView>(
      summary: text, direction: l.layoutDirection, details: nil,
      dismissLabel: l.app("composer.dismissNotice"), combineForVoiceOver: true, onDismiss: dismiss)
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
      DataAttachmentSource(prepared), name: Self.imageName(format), imageFormat: format,
      capabilities: capabilities,
      request: request, failed: failed)
  }

  private func pastedImage(_ data: Data?) {
    guard let data else { return failed(SessionComposer.unreadable(Self.imageName(nil))) }
    attachImage(data, converting: .png)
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
      await composer.send(capabilities: capabilities, mode: mode, request: request)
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
    // A tap while the change is pending must not send with the previous mode.
    changingMode = true
    Task {
      defer { changingMode = false }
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

/// A filled glyph needs its own disabled appearance because its background keeps the tint.
private struct ComposerActionStyle: ButtonStyle {
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label.opacity(enabled ? (configuration.isPressed ? 0.65 : 1) : 0.35)
  }
}

private extension View {
  @ViewBuilder func composerCardBackground() -> some View {
    let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
    #if os(iOS)
      if #available(iOS 26, *) {
        glassEffect(.regular, in: shape)
      } else {
        background { composerCardFill(shape, color: Color(uiColor: composerBackground)) }
      }
    #else
      background { composerCardFill(shape, color: Color(nsColor: .windowBackgroundColor)) }
    #endif
  }

  private func composerCardFill(_ shape: RoundedRectangle, color: Color) -> some View {
    shape.fill(color)
      .shadow(color: .black.opacity(0.09), radius: 6, y: 2)
      .overlay { shape.strokeBorder(.primary.opacity(0.14), lineWidth: 0.5) }
  }
}

/// Both editors share the field, card and input tools. Only the session supplies trailing actions.
struct ComposerCard<Field: View, Trailing: View>: View {
  let lineHeight: CGFloat
  var tight = false
  var scrollTools = false
  let attach: ComposerAttachControl
  let focused: Bool
  var dismissTerminalKeyboard: (() -> Void)?
  let dismissEditor: () -> Void
  let pastedImage: @MainActor (Data?) -> Void
  @ViewBuilder let field: Field
  @ViewBuilder let trailing: Trailing
  @Environment(\.terminalShortcutToggle) private var shortcutToggle
  @Environment(\.softwareKeyboardShown) private var keyboardShown
  @Environment(\.localizer) private var l
  #if os(iOS)
    @Environment(\.scenePhase) private var scenePhase
    @State private var hasClipboardImage = false
  #endif

  var body: some View {
    VStack(spacing: 0) {
      field
        .padding(.horizontal, 16)
        .padding(.vertical, ComposerCardLayout.fieldPadding(lineHeight))
        .frame(minHeight: ComposerCardLayout.oneLine(lineHeight))
      HStack(spacing: 0) {
        // Keep the send actions fixed when all tools cannot fit on a narrow phone. The tools stay in one scroll
        // view whether or not they scroll: `scrollTools` changes with the keyboard of a phone on its side, and tools
        // built again as the attach menu opens take its view out of the window, which UIKit throws on.
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 0) {
            attach
            inputButtons
          }
        }
        .scrollEdgeFade(.horizontal, showsIndicators: false)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .frame(height: touchTargetSide)
        // Where they do not scroll they take their own width, leaving the rest to `trailing`.
        .fixedSize(horizontal: !scrollTools, vertical: false)
        trailing
      }
      .padding(.horizontal, 4)
    }
    .padding(.bottom, tight ? 0 : ComposerCardLayout.bottomInset)
    .composerCardBackground()
  }

  @ViewBuilder private var inputButtons: some View {
    #if os(iOS)
      if attach.capabilities.canAttachImages {
        Button(action: pasteImage) {
          composerToolGlyph(composerIcon(.clipboardPaste))
        }
        .disabled(!hasClipboardImage)
        .accessibilityLabel(Text(verbatim: l.shared("common.paste")))
        .accessibilityValue(Text(verbatim: l.shared("composer.image")))
        .accessibilityIdentifier("composer.pasteImage")
        .onChange(of: scenePhase, initial: true) {
          if scenePhase == .active { hasClipboardImage = PasteClipboard.board.hasImages }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
          if scenePhase == .active { hasClipboardImage = PasteClipboard.board.hasImages }
        }
      }
    #endif
    if let shortcutToggle {
      Button {
        shortcutToggle.wrappedValue.toggle()
      } label: {
        composerToolGlyph(composerIcon(.keyboard))
          .background {
            if shortcutToggle.wrappedValue {
              Circle().fill(.tint.opacity(0.15)).padding(5)
            }
          }
      }
      .accessibilityLabel(Text(verbatim: l.app("terminal.shortcuts")))
      .accessibilityAddTraits(shortcutToggle.wrappedValue ? .isSelected : [])
    }
    if keyboardShown && (focused || dismissTerminalKeyboard != nil) {
      // Keep one control in the composer row for both inputs, outside the terminal's grid.
      Button {
        if focused {
          dismissEditor()
        } else {
          dismissTerminalKeyboard?()
        }
      } label: {
        composerToolGlyph(KeyboardDismissIcon(size: 18.5).dynamicTypeSize(.large))
      }
      .accessibilityLabel(Text(verbatim: l.app("terminal.key.hideKeyboard")))
    }
  }

  #if os(iOS)
    // Only a deliberate tap requests providers. iOS may ask for permission.
    private func pasteImage() {
      let board = PasteClipboard.board
      hasClipboardImage = board.hasImages
      guard hasClipboardImage else { return }
      ComposerEditor.pasteImages(pastedImage)
    }
  #endif
}

// Aim for a 17–18 pt drawing. Most paths span 22 of 24 units, but Plus spans 16 and X is diagonal.
private func composerIcon(_ icon: LucideIcon) -> some View {
  let size: CGFloat =
    switch icon {
    case .plus: 26
    case .x: 22
    case .mousePointerClick: 20
    default: 19
    }
  return icon.view(size: size).dynamicTypeSize(.large)
}

// Color only the label so the editor, menu actions and presented pickers inherit the app tint.
private func composerToolGlyph(_ icon: some View) -> some View {
  composerGlyph(icon.foregroundStyle(.tint))
}

private func composerGlyph(_ icon: some View) -> some View {
  icon.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .frame(width: touchTargetSide, height: touchTargetSide)
    .contentShape(Rectangle())
}

/// Photos owns the temporary URL only during import. An open handle keeps the bytes readable while the
/// upload waits for a slot, even after the picker removes its file.
struct LibraryVideo: Transferable, AttachmentSource {
  let name: String
  let size: Int
  private let handle: FileHandle

  init(url: URL) throws {
    name = url.lastPathComponent
    handle = try FileHandle(forReadingFrom: url)
    size = Int(try handle.seekToEnd())
  }

  func read(offset: Int, count: Int) throws -> Data {
    try handle.seek(toOffset: UInt64(offset))
    return try handle.read(upToCount: count) ?? Data()
  }

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .movie) { try LibraryVideo(url: $0.file) }
  }

  static func isVideo(_ types: [UTType]) -> Bool {
    types.contains { $0.conforms(to: .movie) }
      && !types.contains { $0.conforms(to: .image) || $0.conforms(to: .livePhoto) }
  }
}

extension SessionComposer {
  func attachLibraryItem(
    _ item: PhotosPickerItem, capabilities: ComposerCapabilities, request: @escaping Request,
    failed: @escaping @MainActor (DaemonError) -> Void
  ) {
    let movie = LibraryVideo.isVideo(item.supportedContentTypes)
    let suffix = item.supportedContentTypes.first { $0.conforms(to: .movie) }?.preferredFilenameExtension
    let videoName = "video-\(Int(Date().timeIntervalSince1970))" + (suffix.map { ".\($0)" } ?? "")
    attachLibraryItem(
      name: movie ? videoName : ComposerBar.imageName(nil), isVideo: movie,
      load: {
        if movie {
          guard let video = try? await item.loadTransferable(type: LibraryVideo.self) else { return nil }
          return .file(name: video.name, source: video)
        }
        guard let data = try? await item.loadTransferable(type: Data.self),
          let bytes = ImageConversion.prepared(data, converting: .jpeg)
        else { return nil }
        let format = PastedImage.format(of: bytes)
        return .image(name: ComposerBar.imageName(format), data: bytes, format: format)
      },
      capabilities: capabilities, request: request, failed: failed)
  }
}

/// The attachment menu offers the photo library, camera and Files where supported.
struct ComposerAttachControl: View {
  let capabilities: ComposerCapabilities
  /// Takes an image, with how to convert one in a format the daemon does not take.
  var attachImage: (Data, ImageConversion) -> Void
  /// Takes a file picked from Files.
  var attachFile: (URL) -> Void
  var attachLibraryItem: (PhotosPickerItem) -> Void
  /// Told of an image picked or taken whose bytes could not be loaded.
  var unreadableImage: () -> Void
  @Environment(\.localizer) private var l
  @State private var picked: [PhotosPickerItem] = []
  @State private var choosingPhotos = false
  @State private var choosingFiles = false
  @State private var takingPhoto = false
  @State private var receiver = Latest<Receiver>()

  /// What takes a picked photo or file.
  private struct Receiver {
    let image: (Data, ImageConversion) -> Void
    let file: (URL) -> Void
    let unreadable: () -> Void
  }

  /// Declares the pickers and the camera apart from the control, which is evaluated with the session: declared again,
  /// they would replace a menu open in a sheet over the composer.
  private struct Pickers: ViewModifier {
    @Binding var picked: [PhotosPickerItem]
    @Binding var choosingPhotos: Bool
    @Binding var choosingFiles: Bool
    @Binding var takingPhoto: Bool
    let videos: Bool
    let receiver: Latest<Receiver>

    func body(content: Content) -> some View {
      content
        .photosPicker(
          isPresented: $choosingPhotos, selection: $picked, maxSelectionCount: AttachmentRoute.maxImagesPerMessage,
          matching: videos ? .any(of: [.images, .videos]) : .images, preferredItemEncoding: .compatible
        )
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) {
          result in
          guard case .success(let urls) = result else { return }
          for url in urls { receiver.value.file(url) }
        }
        #if os(iOS)
          .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker(
              onPhoto: { data in receiver.value.image(data, .jpeg) }, onUnreadable: { receiver.value.unreadable() }
            )
            .ignoresSafeArea()
          }
        #endif
    }
  }

  private var cameraAvailable: Bool {
    #if os(iOS)
      UIImagePickerController.isSourceTypeAvailable(.camera)
    #else
      false
    #endif
  }

  var body: some View {
    if capabilities.canAttachImages || capabilities.canAttachFiles {
      let _ = receiver.take(Receiver(image: attachImage, file: attachFile, unreadable: unreadableImage))
      menu
        .modifier(
          Pickers(
            picked: $picked, choosingPhotos: $choosingPhotos, choosingFiles: $choosingFiles, takingPhoto: $takingPhoto,
            videos: capabilities.canAttachFiles, receiver: receiver)
        )
        .onChange(of: picked) {
          let items = picked
          guard !items.isEmpty else { return }
          picked = []
          for item in items { attachLibraryItem(item) }
        }
    }
  }

  /// What the menu's items show.
  private struct ShownItems: Equatable {
    var images: Bool
    var camera: Bool
    var files: Bool
    var language: String
  }

  private var menu: some View {
    let shown = ShownItems(
      images: capabilities.canAttachImages, camera: capabilities.canAttachImages && cameraAvailable,
      files: capabilities.canAttachFiles, language: l.language)
    return Menu {
      // The composer is evaluated on every event of any session, which would replace the open menu and drop a tap.
      SteadyMenuItems(shown: shown, actions: ()) { _ in
        if shown.images {
          Button {
            choosingPhotos = true
          } label: {
            Label(l.app("composer.attach.photoLibrary"), lucide: .images)
          }
        }
        if shown.camera {
          Button {
            takingPhoto = true
          } label: {
            Label(l.app("composer.attach.camera"), lucide: .camera)
          }
        }
        if shown.files {
          Button {
            choosingFiles = true
          } label: {
            Label(l.app("composer.attach.files"), lucide: .folder)
          }
        }
      }
    } label: {
      composerToolGlyph(composerIcon(.plus))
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
