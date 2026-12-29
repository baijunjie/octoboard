import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// The composer's VoiceOver focus as it tracks it: each element of a queued message's row (its text and badges, Send
/// now, its menu), to tell that focus is in the row a hand-off is for (`QueueHandoff`), and the field. Focus
/// is put only on a row's menu, never on its Send now, where a repeated activation would send it, or on the field
/// ("The queue line" in `docs/product/composer-queue.md`).
enum ComposerFocus: Hashable {
  case details(String)
  case sendNow(String)
  case menu(String)
  case field

  /// The queued message whose row holds this focus; nil for the field.
  var row: String? {
    switch self {
    case .details(let id), .sendNow(let id), .menu(let id): id
    case .field: nil
    }
  }
}

extension EnvironmentValues {
  /// Asks for VoiceOver focus as a queued message's row leaves. The system tells no one what was asked while VoiceOver
  /// is off, so a test puts its own here, as with `announce`.
  @Entry var requestQueueFocus: @MainActor (AccessibilityFocusState<ComposerFocus?>.Binding, ComposerFocus) -> Void = {
    $0.wrappedValue = $1
  }
}

/// Moves VoiceOver focus on from a queued message's row that left after its Send now, Withdraw or Transfer to
/// (`QueueHandoff`): to the menu of the row now in its place, else of the row before it, else to the field.
struct QueueFocusHandoff: ViewModifier {
  @Binding var handoff: QueueHandoff?
  var focus: AccessibilityFocusState<ComposerFocus?>.Binding
  /// The queue's message ids as they are when called.
  var queued: @MainActor () -> [String]
  @Environment(\.requestQueueFocus) private var requestFocus

  func body(content: Content) -> some View {
    content
      .onChange(of: queued()) { _, ids in handOff(ids) }
      // Focus moved out of the row the hand-off was for, to anything but that row's message leaving with it: nothing to
      // hand on from there any more (`QueueHandoff.stands`).
      .onChange(of: focus.wrappedValue) { _, now in
        if let gone = handoff, !gone.stands(focusRow: now?.row, queued: queued()) { handoff = nil }
      }
  }

  /// A hand-off still recorded here stands: focus moving anywhere outside the row dropped it (the focus `onChange`
  /// above). A nil `AccessibilityFocusState` means focus is on something unbound (the conversation, the bar), not that
  /// it left the screen: so only a nil that comes as the message leaves counts as focus going with its row.
  private func handOff(_ ids: [String]) {
    guard let gone = handoff, let target = gone.target(after: ids) else { return }
    handoff = nil
    // Checked again here, so `target` is used only while the hand-off stands.
    guard gone.stands(focusRow: focus.wrappedValue?.row, queued: ids) else { return }
    switch target {
    case .menu(let id): requestFocus(focus, .menu(id))
    case .field: requestFocus(focus, .field)
    }
  }
}

/// A session's queued messages, those that wait on its input box first (`QueueRows`). Only the order of an outstanding
/// drag is provisional. Any new daemon snapshot wins, including
/// a withdrawal or a change of state while the move is in flight.
struct QueuedMessageList: View {
  let client: DeviceClient
  let composer: SessionComposer
  var focus: AccessibilityFocusState<ComposerFocus?>.Binding
  @Binding var handoff: QueueHandoff?
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @State private var presence = SheetPresence()
  @State private var failure: DialogFailure?
  @State private var viewedID: String?
  @State private var moving = false
  @State private var provisional: [ControlOutput.QueuedMessage]?
  /// How wide the content of a row with a drag handle is, which the rows without one keep to, so that every row's
  /// buttons stand in one column.
  @State private var widthBesideHandle: CGFloat?

  private var messages: [ControlOutput.QueuedMessage] { client.store.queue(composer.session) }

  var body: some View {
    let rows = provisional ?? QueueRows.inWriteOrder(messages)
    // The rows that can take another place, after those that wait on the input box.
    let waiting = rows.count(where: { $0.wait != nil })
    let dragged = !moving && client.isConnected && rows.count - waiting > 1
    let besideHandles = dragged ? widthBesideHandle : nil
    NavigationStack {
      List {
        ForEach(Array(rows.enumerated()), id: \.element.id) { index, message in
          let handle = dragged && message.wait == nil && message.state != .sending
          QueuedMessageRow(
            client: client, message: message, composer: composer, index: index,
            moves: message.wait == nil && rows.count - waiting > 1,
            earlier: QueueRows.place(movingRow: index, to: index - 1, of: rows, in: messages),
            later: QueueRows.place(movingRow: index, to: index + 1, of: rows, in: messages),
            focus: focus, handoff: $handoff, view: { viewedID = message.id }, report: report
          )
          .frame(maxWidth: handle ? nil : besideHandles, alignment: .leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGFloat.self) {
            $0.size.width
          } action: { width in
            if handle { widthBesideHandle = width }
          }
          .disabled(moving)
          .moveDisabled(!handle)
        }
        .onMove { offsets, destination in
          move(rows, from: offsets, to: destination)
        }
      }
      .scrollEdgeFade()
      #if os(iOS)
        .environment(\.editMode, .constant(rows.count - waiting > 1 ? .active : .inactive))
      #endif
      .navigationTitle(Text(verbatim: l.shared("queue.label")))
      .navigationBarTitleDisplayModeInline()
      .navigationDestination(item: $viewedID) { id in
        if let message = messages.first(where: { $0.id == id }) {
          ScrollView {
            QueuedMessageText(
              pieces: MessageSegments.shown(message, windows: client.store.hostPaths.windows),
              command: message.command, style: .body
            )
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
          }
          .scrollEdgeFade()
          .navigationTitle(Text(verbatim: l.shared("queue.label")))
          .navigationBarTitleDisplayModeInline()
        }
      }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton { dismiss() }
        }
      }
    }
    .onChange(of: messages) {
      provisional = nil
      if let viewedID, !messages.contains(where: { $0.id == viewedID }) { self.viewedID = nil }
    }
    .sheetFailures($failure, presence: presence)
  }

  private func move(_ rows: [ControlOutput.QueuedMessage], from offsets: IndexSet, to gap: Int) {
    guard !moving, client.isConnected, rows == QueueRows.inWriteOrder(messages), offsets.count == 1,
      let from = offsets.first, (0...rows.count).contains(gap)
    else { return }
    // Among the rows that wait on the input box, which are written first, a row can only be put after them all.
    let destination = max(gap, rows.count(where: { $0.wait != nil }))
    // List supplies a gap in the original list. The daemon inserts after removing the source.
    let to = destination > from ? destination - 1 : destination
    guard let position = QueueRows.place(movingRow: from, to: to, of: rows, in: messages) else { return }
    var ordered = rows
    ordered.move(fromOffsets: offsets, toOffset: destination)
    provisional = ordered
    moving = true
    Task {
      defer {
        moving = false
        provisional = nil
      }
      if let error = await composer.moveQueued(
        rows[from].id, to: position,
        request: { body throws(RequestError) in
          try await client.request(body)
        })
      {
        report(error, l.shared("queue.changeFailedTitle"), nil)
      }
    }
  }

  private func report(_ error: DaemonError, _ title: String, _ session: String?) {
    if presence.shown {
      let context = session.flatMap { ErrorAlert.sessionLines($0, store: client.store, l: l) }
      failure = DialogFailure(title: title, error: error, extra: [context, client.name].compactMap { $0 })
    } else {
      client.report(error, title: title, session: session)
    }
  }
}

private struct QueuedMessageRow: View {
  let client: DeviceClient
  let message: ControlOutput.QueuedMessage
  let composer: SessionComposer
  /// The row's place in the list, which focus is handed on from.
  let index: Int
  /// Whether the menu offers to move the message, and the places in the daemon's queue that Move earlier and Move later
  /// take it to; nil where it has nowhere to go.
  let moves: Bool
  let earlier: Int?
  let later: Int?
  var focus: AccessibilityFocusState<ComposerFocus?>.Binding
  @Binding var handoff: QueueHandoff?
  @Environment(\.localizer) private var l
  @Environment(\.requestQueueFocus) private var requestFocus
  let view: () -> Void
  let report: (DaemonError, String, String?) -> Void
  /// The action of this row on its way, which holds the row's other actions until it is answered.
  @State private var pending: Action?
  /// Whether VoiceOver focus was last in this row: an item of the row's menu (Transfer to's submenu above all) is
  /// chosen with focus in the system's menu, where the row's focus reads nil, so the hand-off is decided from where it
  /// was. Only focus moving to an element the composer tracks outside this row drops it; focus anywhere else reads nil
  /// and keeps it.
  @State private var focusWasInRow = false

  private enum Action { case send, menu }

  private var sending: Bool { message.state == .sending }
  /// Whether it is told as waiting on the input box: its Send now is then in the banner over the session's view
  /// (`WaitingMessageEntry`).
  private var waits: Bool { message.wait.map { $0.reason != .sending } ?? false }
  private var editing: Bool { composer.editing?.message == message.id }
  /// The mode the menu and the badge show: while the message is edited, the one it goes back to afterwards, the daemon
  /// holding it as manual meanwhile.
  private var mode: ControlInput.QueuedMode {
    editing ? composer.editing?.shownMode ?? .manual : SessionComposer.mode(of: message)
  }
  private var available: Bool { pending == nil && client.isConnected }
  private var editable: Bool { SessionComposer.isEditable(message) }
  /// Why Edit is unavailable: the content the composer cannot hold; empty while the message is being handed over or
  /// edited, where the state says why, and for the moment the save of another's edit is on its way; nil where it is
  /// available.
  private var editReason: String? {
    if !editable { return l.shared("queue.editUnreadable.reason") }
    return sending || editing || composer.editing?.saving == true ? "" : nil
  }

  var body: some View {
    HStack(spacing: 4) {
      details.frame(maxWidth: .infinity, alignment: .leading)
      actions
    }
    .moveDisabled(pending != nil)
    .listRowBackground(editing ? Color.accentColor.opacity(0.12) : nil)
    .onChange(of: focus.wrappedValue) { _, now in
      if let now { focusWasInRow = now.row == message.id }
    }
    .onChange(of: waits) { _, waits in
      // VoiceOver focus on the Send now that goes while its row stays.
      if waits, focus.wrappedValue == .sendNow(message.id) { requestFocus(focus, .menu(message.id)) }
    }
  }

  private var details: some View {
    VStack(alignment: .leading, spacing: 4) {
      let pieces = MessageSegments.line(message, windows: client.store.hostPaths.windows)
      if !pieces.isEmpty {
        Button(action: view) {
          QueuedMessageText(pieces: pieces, command: message.command)
            .multilineTextAlignment(.leading)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(.plain)
        .accessibilityHint(Text(verbatim: l.shared("queue.view")))
        .accessibilityFocused(focus, equals: .details(message.id))
      }
      badges
    }
  }

  /// The mode (that it waits on the input box instead, where it does, as delivery has it already), Command, the files it
  /// carries, why it came back, and Editing, wrapping onto more lines where they do not fit on one.
  private var badges: some View {
    FlowLayout(spacing: 6) { badgeItems }
      .font(.caption)
  }

  @ViewBuilder private var badgeItems: some View {
    if waits {
      SoftBadge(l.shared("queue.wait"), tint: SemanticForeground.warningText.color)
        .accessibilityFocused(focus, equals: .details(message.id))
    } else if message.wait == nil {
      SoftBadge(
        l.shared(mode == .whenIdle ? "composer.mode.when_idle" : "composer.mode.manual"),
        icon: mode == .whenIdle ? .clock : .mousePointerClick
      )
      .accessibilityFocused(focus, equals: .details(message.id))
    }
    if message.command {
      SoftBadge(l.shared("queue.command")).accessibilityFocused(focus, equals: .details(message.id))
    }
    let files = MessageSegments.attachmentCount(of: message)
    if files > 0 {
      Label {
        Text(verbatim: l.shared("queue.attachments", files))
      } icon: {
        LucideIcon.paperclip.view(size: 14)
      }
      .labelStyle(.compactInline)
      .foregroundStyle(.secondary)
      .accessibilityFocused(focus, equals: .details(message.id))
    }
    if let failure = message.failure {
      HStack(spacing: 2) {
        SoftBadge(
          l.shared(failure.kind == .refused ? "queue.refused" : "queue.notDelivered"),
          tint: SemanticForeground.dangerText.color
        )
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
    HStack(spacing: 0) {
      // Not while the message is edited: what would go is not what the editor holds. While it is being handed over it
      // is busy, its spinner saying so, and unavailable like the app's other busy buttons, which VoiceOver reads as
      // dimmed and keeps its focus on. While it waits on the input box it has none here (`waits`).
      if !waits {
        iconButton(
          .send, label: l.shared("queue.sendNow"), action: .send, enabled: !sending && !editing, busy: sending
        ) {
          if let refusal = await leave({ await composer.sendQueuedNow(message.id, request: request) }) {
            report(refusal, l.shared("composer.sendFailedTitle"), nil)
          }
        }
        .accessibilityFocused(focus, equals: .sendNow(message.id))
      }
      menu
        .accessibilityFocused(focus, equals: .menu(message.id))
    }
  }

  private struct ShownItems: Equatable {
    var editable: Bool
    var editReason: String?
    var mode: ControlInput.QueuedMode
    var sending: Bool
    var editing: Bool
    var moves: Bool
    var canMoveEarlier: Bool
    var canMoveLater: Bool
    var language: String
  }

  private var menu: some View {
    let shown = ShownItems(
      editable: editable, editReason: editReason, mode: mode, sending: sending, editing: editing, moves: moves,
      canMoveEarlier: earlier != nil && !sending, canMoveLater: later != nil && !sending, language: l.language)
    return Menu {
      SteadyMenuItems(shown: shown, actions: self) { latest in items(shown, latest) }
    } label: {
      ListActionIcon.more
        .pendingLabel(pending == .menu, plain: true)
    }
    // The daemon can still accept a withdrawal during part of delivery.
    .buttonStyle(.borderless)
    .disabled(!available)
    .accessibilityLabel(Text(verbatim: l.shared("queue.actions")))
  }

  @ViewBuilder private func items(_ shown: ShownItems, _ latest: Latest<Self>) -> some View {
    Button {
      latest.value.view()
    } label: {
      Label(l.shared("queue.view"), lucide: .fileText)
    }
    // Unavailable for a message the composer cannot hold, with the reason under its name and the whole sentence as
    // its hint; while the message is handed over or edited, or another's edit is being saved, with no words for why.
    ReasonedMenuButton(title: l.shared("queue.edit"), lucide: .pencil, reason: shown.editReason) {
      latest.value.edit()
    }
    .accessibilityHint(Text(verbatim: shown.editable ? "" : l.shared("queue.editUnreadable")))
    Picker(selection: Binding(get: { shown.mode }, set: { latest.value.pickMode($0) })) {
      Label(l.shared("composer.mode.when_idle"), lucide: .clock).tag(ControlInput.QueuedMode.whenIdle)
      Label(l.shared("composer.mode.manual"), lucide: .mousePointerClick).tag(ControlInput.QueuedMode.manual)
    } label: {
      EmptyView()
    }
    .pickerStyle(.inline)
    .disabled(shown.sending)
    Divider()
    transfer(shown, latest)
    if shown.moves {
      Divider()
      Button {
        if let earlier = latest.value.earlier { latest.value.move(to: earlier) }
      } label: {
        Label(l.shared("queue.moveEarlier"), lucide: .arrowUp)
      }
      .disabled(!shown.canMoveEarlier)
      Button {
        if let later = latest.value.later { latest.value.move(to: later) }
      } label: {
        Label(l.shared("queue.moveLater"), lucide: .arrowDown)
      }
      .disabled(!shown.canMoveLater)
    }
    Divider()
    Button(role: .destructive) {
      latest.value.withdraw()
    } label: {
      Label(l.shared("queue.withdraw"), lucide: .x)
    }
    .tint(.red)
  }

  /// Transfer to: the sessions the message can move to (`QueueTransferItems`). While the message is edited, a disabled
  /// entry with no submenu, as Send now is: what would go is not what the editor holds.
  @ViewBuilder private func transfer(_ shown: ShownItems, _ latest: Latest<Self>) -> some View {
    let label = Label(l.shared("queue.transfer"), lucide: .share)
    if shown.editing {
      Button {
      } label: {
        label
      }
      .disabled(true)
    } else {
      Menu {
        QueueTransferItems(store: client.store, session: composer.session) { latest.value.transferMessage(to: $0) }
      } label: {
        label
      }
      .disabled(shown.sending)
    }
  }

  private func iconButton(
    _ icon: LucideIcon, label: String, action: Action, enabled: Bool, busy: Bool = false,
    run body: @escaping @MainActor () async -> Void
  ) -> some View {
    Button {
      perform(action, body)
    } label: {
      ListActionIcon(lucide: icon).pendingLabel(busy || pending == action, plain: true)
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

  private func edit() {
    perform(.menu) {
      await composer.edit(message, windows: client.store.hostPaths.windows, request: request, failed: changeFailed)
    }
  }

  private func pickMode(_ mode: ControlInput.QueuedMode) {
    perform(.menu) {
      await composer.pickMode(mode, of: message.id, request: request, failed: changeFailed)
    }
  }

  private func withdraw() {
    perform(.menu) {
      if let refusal = await leave({ await composer.withdrawQueued(message.id, request: request) }) {
        report(refusal, l.shared("queue.withdrawFailedTitle"), nil)
      }
    }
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
        report(
          error, l.shared("queue.transferFailedTitle"),
          QueueTransfer.alertSession(for: error, from: composer.session, to: target))
      }
    }
  }

  private func changeFailed(_ error: DaemonError) {
    report(error, l.shared("queue.changeFailedTitle"), nil)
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

/// The sessions a queued message can move to (`QueueTransfer.targets`), each by its title over its agent and account, so
/// that two sessions sharing a title are told apart; choosing one moves the message at once. A disabled item saying so
/// when there is none. A view of its own, so that following the sessions leaves the rest of the menu alone.
private struct QueueTransferItems: View {
  let store: DeviceStore
  let session: String
  let transfer: (String) -> Void
  @Environment(\.localizer) private var l

  private struct Target: Equatable {
    var id: String
    var title: String
    var agent: String
  }

  private struct ShownTargets: Equatable {
    var targets: [Target]
    var language: String
  }

  var body: some View {
    let targets = store.sessions[session].map { QueueTransfer.targets(store.sessions.values, from: $0) } ?? []
    let shown = ShownTargets(
      targets: targets.map {
        Target(
          id: $0.id, title: SessionFormat.title($0), agent: QueueTransfer.agentLabel(of: $0, store: store, l.words))
      }, language: l.language)
    SteadyMenuItems(shown: shown, actions: transfer) { latest in
      if shown.targets.isEmpty {
        Button {
        } label: {
          Label(l.shared("queue.transferNone"), lucide: .inbox)
        }
        .disabled(true)
      }
      ForEach(shown.targets, id: \.id) { target in
        // The agent and account as the item's subtitle, which the menu shows under the title but leaves out of the
        // item's accessibility label.
        Button {
          latest.value(target.id)
        } label: {
          Text(verbatim: target.title)
          Text(verbatim: target.agent)
        }
        .accessibilityLabel(Text(verbatim: [target.title, target.agent].joined(separator: ", ")))
      }
    }
  }
}

/// The inline chips stay in the text so they wrap and truncate with the message.
struct QueuedMessageText: View {
  let pieces: [MessageSegments.Shown]
  let command: Bool
  var style: Font.TextStyle = .callout
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let font = Font.system(style)
    message.font(command ? font.monospaced() : font)
  }

  private var message: Text {
    #if canImport(UIKit)
      let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(typeSize))
      let font = UIFont.preferredFont(forTextStyle: style == .body ? .body : .callout, compatibleWith: traits)
    #endif
    return pieces.reduce(Text(verbatim: "")) { line, piece in
      let chip: (symbol: LucideIcon, name: String)
      switch piece {
      case .text(let text): return Text("\(line)\(Text(verbatim: text))")
      case .mention(let kind, let label):
        chip = (kind == .directory ? .folder : kind == .session ? .messageSquare : .file, label)
      case .image(let name): chip = (.image, name)
      case .file(let name): chip = (.file, name)
      }
      var icon = Text(Image(lucide: chip.symbol))
      #if canImport(UIKit)
        // A plain image sits entirely above the baseline. Center it on the capital letters.
        if let height = chip.symbol.uiImage?.size.height {
          icon = icon.baselineOffset((font.capHeight - height) / 2)
        }
      #endif
      let shown = Text("\(icon)\(Text(verbatim: "\u{2009}" + chip.name))")
        .foregroundStyle(Color.accentColor)
      return Text("\(line)\(shown)")
    }
  }
}
