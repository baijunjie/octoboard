import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The composer's VoiceOver focus as it tracks it: each element of a queued message's row (its text and badges, Send
/// now, Withdraw, its menu), to tell that focus is in the row a hand-off is for (`QueueHandoff`), and the field. Focus
/// is put only on a row's Withdraw, never on its Send now, where a repeated activation would send it, or on the field
/// ("The queue line" in `docs/product/composer-queue.md`).
enum ComposerFocus: Hashable {
  case details(String)
  case sendNow(String)
  case withdraw(String)
  case menu(String)
  case field

  /// The queued message whose row holds this focus; nil for the field.
  var row: String? {
    switch self {
    case .details(let id), .sendNow(let id), .withdraw(let id), .menu(let id): id
    case .field: nil
    }
  }
}

/// A session's composer queue above the composer's field ("The queue line" in `docs/product/composer-queue.md`), in the
/// daemon's order: each message with the start of its text (its mentions, images and files as chips in place), its
/// mode, Command, how many files it carries, Not delivered or Refused with a mark that tells why, and Editing for the
/// one the composer edits; Send now, Withdraw, and a menu with Edit (unavailable for a message the composer cannot
/// hold, `SessionComposer.isEditable`, which the item says with its reason), the two modes, Transfer to and the
/// moves. A message being handed over shows it by its Send now, busy, and its menu is unavailable; its Withdraw stays.
/// A touch screen reorders with the menu's moves, which the desktop offers for every input beside its drag handle. The
/// list scrolls past `maxHeight`, so the field stays in view, and brings the message an edit starts on into view.
///
/// A Send now, Withdraw or Transfer to chosen with VoiceOver focus in its row, or last in it, is recorded in `handoff`,
/// for the composer to move focus on once the message leaves (to the Withdraw of the row now in its place, else of the
/// row before it, else to the field); it is dropped again when the action is refused or its connection drops.
struct QueuedMessageList: View {
  let client: DeviceClient
  let messages: [ControlOutput.QueuedMessage]
  let composer: SessionComposer
  /// The most the list grows to before it scrolls.
  var maxHeight: CGFloat
  var focus: AccessibilityFocusState<ComposerFocus?>.Binding
  @Binding var handoff: QueueHandoff?
  /// The list's content before it scrolls, and its first row, handed to the composer's budget: both follow only the
  /// list's width, never the height it is given.
  @Binding var contentHeight: CGFloat?
  @Binding var rowHeight: CGFloat?
  @Environment(\.localizer) private var l

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(spacing: 0) {
          ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
            if index > 0 { Divider() }
            QueuedMessageRow(
              client: client, message: message, composer: composer, index: index, count: messages.count,
              focus: focus, handoff: $handoff
            )
            .id(message.id)
            // The first row's, read again as another row becomes the first.
            .onGeometryChange(for: CGFloat?.self) {
              index == 0 ? $0.size.height : nil
            } action: {
              if let first = $0 { rowHeight = first }
            }
          }
        }
        .onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: {
          contentHeight = $0
        }
      }
      .scrollBounceBehavior(.basedOnSize)
      // Until measured, as tall as it may be, never collapsed to nothing as it appears.
      .frame(height: min(contentHeight ?? .infinity, maxHeight))
      .onChange(of: composer.editing?.message) { _, edited in
        guard let edited else { return }
        withAnimation(motion()) { proxy.scrollTo(edited) }
      }
    }
    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text(verbatim: l.shared("queue.label")))
  }
}

private struct QueuedMessageRow: View {
  let client: DeviceClient
  let message: ControlOutput.QueuedMessage
  let composer: SessionComposer
  let index: Int
  let count: Int
  var focus: AccessibilityFocusState<ComposerFocus?>.Binding
  @Binding var handoff: QueueHandoff?
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  /// The action of this row on its way, which holds the row's other actions until it is answered.
  @State private var pending: Action?
  /// Whether VoiceOver focus was last in this row: an item of the row's menu (Transfer to's submenu above all) is
  /// chosen with focus in the system's menu, where the row's focus reads nil, so the hand-off is decided from where it
  /// was. Only focus moving to an element the composer tracks outside this row drops it; focus anywhere else reads nil
  /// and keeps it.
  @State private var focusWasInRow = false

  private enum Action { case send, withdraw, menu }

  private var sending: Bool { message.state == .sending }
  private var editing: Bool { composer.editing?.message == message.id }
  /// The mode the menu and the badge show: while the message is edited, the one it goes back to afterwards, the daemon
  /// holding it as manual meanwhile.
  private var mode: ControlInput.QueuedMode {
    editing ? composer.editing?.shownMode ?? .manual : SessionComposer.mode(of: message)
  }
  private var available: Bool { pending == nil && client.isConnected }
  private var editable: Bool { SessionComposer.isEditable(message) }
  /// Why Edit is unavailable: the content the composer cannot hold; empty while the message is being handed over or
  /// edited, where the state says why; nil where it is available.
  private var editReason: String? {
    if !editable { return l.shared("queue.editUnreadable.reason") }
    return sending || editing ? "" : nil
  }

  var body: some View {
    Group {
      if dynamicTypeSize.isAccessibilitySize {
        // At the accessibility text sizes the buttons would leave the text no width: they take a row of their own.
        VStack(alignment: .leading, spacing: 4) {
          details
          HStack {
            Spacer(minLength: 0)
            actions
          }
        }
      } else {
        HStack(alignment: .top, spacing: 6) {
          details.frame(maxWidth: .infinity, alignment: .leading)
          actions
        }
      }
    }
    .padding(.vertical, 6)
    .padding(.leading, 10)
    .padding(.trailing, 4)
    .background(editing ? Color.accentColor.opacity(0.12) : Color.clear)
    .onChange(of: focus.wrappedValue) { _, now in
      if let now { focusWasInRow = now.row == message.id }
    }
  }

  private var details: some View {
    VStack(alignment: .leading, spacing: 4) {
      let pieces = MessageSegments.line(message, windows: client.store.hostPaths.windows)
      if !pieces.isEmpty {
        Self.line(of: pieces)
          .font(message.command ? .callout.monospaced() : .callout)
          .lineLimit(1)
          .truncationMode(.tail)
          .accessibilityFocused(focus, equals: .details(message.id))
      }
      badges
    }
  }

  /// A queued message on one line (`MessageSegments.line`): its text, and each mention, image and file as a chip in its
  /// place, display only: its glyph and its name in the accent tint.
  static func line(of pieces: [MessageSegments.Shown]) -> Text {
    pieces.reduce(Text(verbatim: "")) { line, piece in
      let chip: (symbol: String, name: String)
      switch piece {
      case .text(let text): return Text("\(line)\(Text(verbatim: text))")
      case .mention(let kind, let label):
        chip = (kind == .directory ? "folder" : kind == .session ? "bubble.left" : "doc", label)
      case .image(let name): chip = ("photo", name)
      case .file(let name): chip = ("doc", name)
      }
      let shown = Text("\(Image(systemName: chip.symbol))\(Text(verbatim: "\u{2009}" + chip.name))")
        .foregroundStyle(Color.accentColor)
      return Text("\(line)\(shown)")
    }
  }

  /// The mode, Command, the files it carries, why it came back, and Editing, wrapping onto more lines where
  /// they do not fit on one.
  private var badges: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 6) { badgeItems }
      VStack(alignment: .leading, spacing: 4) { badgeItems }
    }
    .font(.caption)
  }

  @ViewBuilder private var badgeItems: some View {
    SoftBadge(l.shared(mode == .whenIdle ? "composer.mode.when_idle" : "composer.mode.manual"))
      .accessibilityFocused(focus, equals: .details(message.id))
    if message.command {
      SoftBadge(l.shared("queue.command")).accessibilityFocused(focus, equals: .details(message.id))
    }
    let files = MessageSegments.attachmentCount(of: message)
    if files > 0 {
      Label {
        Text(verbatim: l.shared("queue.attachments", files))
      } icon: {
        Image(systemName: "paperclip")
      }
      .labelStyle(.titleAndIcon)
      .foregroundStyle(.secondary)
      .accessibilityFocused(focus, equals: .details(message.id))
    }
    if let failure = message.failure {
      HStack(spacing: 2) {
        SoftBadge(l.shared(failure.kind == .refused ? "queue.refused" : "queue.notDelivered"), tint: .red)
          .accessibilityFocused(focus, equals: .details(message.id))
        let error = DaemonError(code: failure.code, params: failure.params, message: failure.message)
        FailureMark(title: l.shared("queue.failureReason"), message: l.message(error), detail: l.unwordedText(error))
          .accessibilityFocused(focus, equals: .details(message.id))
      }
    }
    if editing {
      SoftBadge(l.shared("queue.editing"), tint: .accentColor).accessibilityFocused(focus, equals: .details(message.id))
    }
  }

  private var actions: some View {
    HStack(spacing: 8) {
      // Not while the message is edited: what would go is not what the editor holds. While it is being handed over it
      // is busy, its spinner saying so, and unavailable like the app's other busy buttons, which VoiceOver reads as
      // dimmed and keeps its focus on.
      iconButton(
        "paperplane", label: l.shared("queue.sendNow"), action: .send, enabled: !sending && !editing, busy: sending
      ) {
        if let refusal = await leave({ await composer.sendQueuedNow(message.id, request: request) }) {
          client.report(refusal, title: l.shared("composer.sendFailedTitle"))
        }
      }
      .accessibilityFocused(focus, equals: .sendNow(message.id))
      iconButton("xmark", label: l.shared("queue.withdraw"), action: .withdraw, enabled: true) {
        if let refusal = await leave({ await composer.withdrawQueued(message.id, request: request) }) {
          client.report(refusal, title: l.shared("queue.withdrawFailedTitle"))
        }
      }
      .accessibilityFocused(focus, equals: .withdraw(message.id))
      menu
        .accessibilityFocused(focus, equals: .menu(message.id))
    }
  }

  private var menu: some View {
    Menu {
      // Unavailable for a message the composer cannot hold, with the reason under its name and the whole sentence as
      // its hint; while the message is handed over or edited, with no words for why.
      ReasonedMenuButton(title: l.shared("queue.edit"), systemImage: "pencil", reason: editReason) {
        perform(.menu) {
          await composer.edit(
            message, windows: client.store.hostPaths.windows, request: request, failed: changeFailed)
        }
      }
      .accessibilityHint(Text(verbatim: editable ? "" : l.shared("queue.editUnreadable")))
      Picker(
        selection: Binding(
          get: { mode },
          set: { picked in
            perform(.menu) {
              await composer.pickMode(picked, of: message.id, request: request, failed: changeFailed)
            }
          })
      ) {
        Label(l.shared("composer.mode.when_idle"), systemImage: "clock").tag(ControlInput.QueuedMode.whenIdle)
        Label(l.shared("composer.mode.manual"), systemImage: "hand.raised").tag(ControlInput.QueuedMode.manual)
      } label: {
        EmptyView()
      }
      .pickerStyle(.inline)
      .disabled(sending)
      Divider()
      transfer
      Divider()
      Button {
        move(to: index - 1)
      } label: {
        Label(l.shared("queue.moveEarlier"), systemImage: "arrow.up")
      }
      .disabled(index <= 0 || sending)
      Button {
        move(to: index + 1)
      } label: {
        Label(l.shared("queue.moveLater"), systemImage: "arrow.down")
      }
      .disabled(index >= count - 1 || sending)
    } label: {
      glyph("ellipsis.circle")
        .pendingLabel(pending == .menu)
    }
    // Unavailable while the message is being handed over: none of its entries could act; an already open menu's
    // entries are unavailable too.
    .disabled(!available || sending)
    .accessibilityLabel(Text(verbatim: l.shared("queue.actions")))
  }

  /// Transfer to: the sessions the message can move to (`QueueTransfer.targets`), read as the menu opens, each by its
  /// title over its agent and account, so that two sessions sharing a title are told apart;
  /// choosing one moves the message at once. A disabled item saying so when there is none; while the message is
  /// edited, a disabled entry with no submenu, as Send now is: what would go is not what the editor holds.
  @ViewBuilder private var transfer: some View {
    let label = Label(l.shared("queue.transfer"), systemImage: "square.and.arrow.up")
    if editing {
      Button {
      } label: {
        label
      }
      .disabled(true)
    } else {
      Menu {
        let targets = transferTargets
        if targets.isEmpty {
          Button {
          } label: {
            Label(l.shared("queue.transferNone"), systemImage: "tray")
          }
          .disabled(true)
        }
        ForEach(targets, id: \.id) { target in
          let title = SessionFormat.title(target)
          // The agent and account as the item's subtitle, which the menu shows under the title and VoiceOver reads
          // after it.
          Button {
            transferMessage(to: target.id)
          } label: {
            Text(verbatim: title)
            Text(verbatim: QueueTransfer.agentLabel(of: target, store: client.store, l.words))
          }
        }
      } label: {
        label
      }
      .disabled(sending)
    }
  }

  /// The sessions the message can be transferred to, as the store holds them now.
  private var transferTargets: [ControlOutput.Session] {
    guard let source = client.store.sessions[composer.session] else { return [] }
    return QueueTransfer.targets(client.store.sessions.values, from: source)
  }

  /// A row button's glyph, its size capped so that three of them leave the text room, over a 44 pt area.
  private func glyph(_ systemImage: String) -> some View {
    Image(systemName: systemImage)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .frame(width: 44, height: 44)
      .contentShape(Rectangle())
  }

  private func iconButton(
    _ systemImage: String, label: String, action: Action, enabled: Bool, busy: Bool = false,
    run body: @escaping @MainActor () async -> Void
  ) -> some View {
    Button {
      perform(action, body)
    } label: {
      glyph(systemImage).pendingLabel(busy || pending == action)
    }
    .buttonStyle(.borderless)
    .disabled(!enabled || !available)
    .accessibilityLabel(Text(verbatim: label))
  }

  /// Runs `action`, which takes the message off the queue, recording it for the hand-off while VoiceOver focus is in
  /// this row or, from the row's menu, was last in it (`focusWasInRow`), and dropping that again where the action was
  /// refused or its connection dropped. Returns the refusal.
  private func leave(_ action: () async -> DaemonError?) async -> DaemonError? {
    if focus.wrappedValue?.row == message.id || (focus.wrappedValue == nil && focusWasInRow) {
      handoff = QueueHandoff(id: message.id, index: index)
    }
    let refusal = await action()
    if (refusal != nil || !client.isConnected), handoff?.id == message.id { handoff = nil }
    return refusal
  }

  private func move(to position: Int) {
    perform(.menu) {
      if let error = await composer.moveQueued(message.id, to: position, request: request) {
        changeFailed(error)
      }
    }
  }

  /// Moves the message to the session `to`, which takes it off this queue as Withdraw does (`leave`, so VoiceOver focus
  /// moves on); a refusal is raised naming the session it is about (`QueueTransfer.alertSession`).
  private func transferMessage(to target: String) {
    perform(.menu) {
      if let error = await leave({ await composer.transferQueued(message.id, to: target, request: request) }) {
        client.report(
          error, title: l.shared("queue.transferFailedTitle"),
          session: QueueTransfer.alertSession(for: error, from: composer.session, to: target))
      }
    }
  }

  private func changeFailed(_ error: DaemonError) {
    client.report(error, title: l.shared("queue.changeFailedTitle"))
  }

  /// Runs `body` as the row's action on its way: the row's actions wait until it is answered.
  private func perform(_ action: Action, _ body: @escaping @MainActor () async -> Void) {
    guard pending == nil else { return }
    pending = action
    Task {
      await body()
      pending = nil
    }
  }

  private var request: SessionComposer.Request {
    let client = client
    return { body throws(RequestError) in try await client.request(body) }
  }
}
