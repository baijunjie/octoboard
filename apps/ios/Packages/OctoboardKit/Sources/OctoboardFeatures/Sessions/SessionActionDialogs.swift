import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The sheets of an existing session's actions that ask something: rename, archive and delete. Each is a route for
/// `@Environment(\.sheets)`; unbinding is asked on the session's row (`confirmingUnbind`), and the list that holds what
/// is asked clears it once the session is unbound. The dialogs that change a running session (hand off, switch account,
/// change model) are `SessionChangeDialogs`.
enum SessionActionDialogs {
  @MainActor
  static func rename(client: DeviceClient, session: ControlOutput.Session) -> SheetRoute {
    SheetRoute(id: "rename-session-\(session.id)") { RenameSessionSheet(client: client, requested: session) }
  }

  /// `inspection` is the answer of an inspection already made for this archive, so the sheet opens with it.
  @MainActor
  static func archive(
    client: DeviceClient, session: ControlOutput.Session,
    inspection: ControlOutput.Event.SessionBranchesInspected? = nil
  ) -> SheetRoute {
    SheetRoute(id: "archive-session-\(session.id)") {
      ArchiveSessionSheet(client: client, requested: session, inspection: inspection)
    }
  }

  @MainActor
  static func delete(client: DeviceClient, session: ControlOutput.Session) -> SheetRoute {
    SheetRoute(id: "delete-session-\(session.id)") { DeleteSessionSheet(client: client, requested: session) }
  }

  @MainActor
  static func deleteArchived(client: DeviceClient, scope: ArchiveScope) -> SheetRoute {
    SheetRoute(id: "delete-archived") { DeleteArchivedSheet(client: client, scope: scope) }
  }
}

/// The desired mark value is explicit so a callback from a stale menu cannot toggle a newer state back.
@MainActor
enum SessionMarkAction {
  case pin(Bool)
  case lock(Bool)

  var titleKey: String {
    switch self {
    case .pin(true): "sidebar.pin"
    case .pin(false): "sidebar.unpin"
    case .lock(true): "sidebar.session.lock"
    case .lock(false): "sidebar.session.unlock"
    }
  }

  var symbol: LucideIcon {
    switch self {
    case .pin(true): .pin
    case .pin(false): .pinOff
    case .lock(true): .lock
    case .lock(false): .lockOpen
    }
  }

  func perform(on id: String, client: DeviceClient, localizer l: Localizer) {
    guard let session = client.store.sessions[id], session.status != .archived else { return }
    let request: SessionRequest
    switch self {
    case .pin(let pinned):
      guard session.pinned != pinned else { return }
      request = SessionActionRequests.pin(session, pinned)
    case .lock(let locked):
      guard session.locked != locked else { return }
      request = SessionActionRequests.lock(session, locked)
    }
    SessionSelection.send(request, client: client, localizer: l)
  }
}

extension SessionMenuModel.Removal {
  var titleKey: String { self == .delete ? "sidebar.session.delete" : "sidebar.session.archive" }
  var symbol: LucideIcon { self == .delete ? .trash2 : .archive }
  var accessibilityKey: String { self == .delete ? "sidebar.session.deleteItem" : "sidebar.session.archiveItem" }

  @MainActor
  func perform(on id: String, client: DeviceClient, sheets: SheetPresenter?, localizer l: Localizer) {
    let sessions = client.store.sessions
    guard let session = sessions[id], !session.locked, Self(session: session, sessions: sessions.values) == self
    else { return }
    switch self {
    case .archive:
      SessionArchiveFlow.archive(session, client: client, sheets: sheets, localizer: l)
    case .delete:
      let hasBound = SessionRules.hasBoundSessions(sessions.values, owner: id)
      if SessionRules.isUnused(session, hasBoundSessions: hasBound) {
        if session.status != .archived, !client.store.queue(id).isEmpty {
          sheets?.present(
            SheetRoute(id: "delete-unused-\(id)") { DeleteUnusedSheet(client: client, requested: session) })
        } else {
          SessionSelection.deleteUnused(session, client: client, localizer: l)
        }
      } else {
        sheets?.present(SessionActionDialogs.delete(client: client, session: session))
      }
    }
  }
}

/// Archiving a session from a control: at once when nothing would be lost, otherwise through the confirmation. Finding
/// that out takes a round trip to the daemon (the bound branches and the processes), during which a repeated press is
/// ignored.
@MainActor
enum SessionArchiveFlow {
  private static var inspecting = Set<String>()

  static func archive(
    _ session: ControlOutput.Session, client: DeviceClient, sheets: SheetPresenter?, localizer l: Localizer
  ) {
    guard let live = client.store.sessions[session.id], live.status != .archived, !live.locked else { return }
    let holds = SessionHolds.of(client)
    if SessionArchiving.asksFirst(sessions: client.store.sessions.values, session: live, holds: holds) {
      sheets?.present(SessionActionDialogs.archive(client: client, session: session))
      return
    }
    guard inspecting.insert(live.id).inserted else { return }
    Task {
      defer { inspecting.remove(live.id) }
      let reply = try? await client.request(SessionActionRequests.inspectBranches([live.id], withProcesses: true))
      let sessions = client.store.sessions
      guard let now = sessions[live.id],
        SessionMenuModel.Removal.shortcut(session: now, sessions: sessions.values) == .archive
      else { return }
      guard case .sessionBranchesInspected(let inspected)? = reply else {
        sheets?.present(SessionActionDialogs.archive(client: client, session: now))
        return
      }
      if SessionArchiving.asksFirst(sessions: client.store.sessions.values, session: now, holds: holds)
        || SessionArchiving.needsConfirmation(inspected)
      {
        sheets?.present(SessionActionDialogs.archive(client: client, session: now, inspection: inspected))
      } else {
        SessionSelection.send(SessionActionRequests.archive(now), client: client, localizer: l)
      }
    }
  }
}

/// The sessions a confirmation lists, each under its agent's mark with its status.
private struct SessionListRows: View {
  let client: DeviceClient
  let sessions: [ControlOutput.Session]
  @Environment(\.localizer) private var l

  var body: some View {
    let statuses = client.store.statuses
    ForEach(sessions, id: \.id) { session in
      HStack(spacing: 8) {
        StatusGlyph(statuses.shown(session))
        AgentMark(agent: session.agent, provider: client.store.provider(session.agent))
        Text(verbatim: SessionFormat.title(session)).lineLimit(1)
        Spacer(minLength: 4)
        Text(verbatim: l.shared(statuses.shown(session).labelKey)).font(.caption).foregroundStyle(.secondary)
      }
    }
  }
}

/// The listed sessions in words, as a lent dialog says them.
@MainActor
private func sessionLines(_ sessions: [ControlOutput.Session], store: DeviceStore, _ l: Localizer) -> [String] {
  sessions.map { SessionFormat.title($0) + " (" + l.shared(store.statuses.shown($0).labelKey) + ")" }
}

/// What the answer of an inspection says over a set of sessions, asked afresh whenever the set changes, so that what
/// joins the scope while a sheet is open is listed before it is taken.
private struct InspectionKey: Equatable {
  var ids: [String]
}

// MARK: - Rename

private struct RenameSessionSheet: View {
  let client: DeviceClient
  let requested: ControlOutput.Session
  @State private var title: String
  @State private var waiting = false
  @State private var failure: DialogFailure?
  @FocusState private var titleFocused: Bool
  @Environment(\.sheets) private var sheets
  @Environment(\.localizer) private var l

  init(client: DeviceClient, requested: ControlOutput.Session) {
    self.client = client
    self.requested = requested
    _title = State(initialValue: requested.namePrefix)
  }

  var body: some View {
    let session = client.store.sessions[requested.id]
    NavigationStack {
      Form {
        Section {
          LockableText(text: $title, locked: waiting) { field in
            TextField(
              l.shared("dialog.session.namePrefix"), text: field,
              prompt: Text(verbatim: l.shared("dialog.session.prefixPlaceholder"))
            )
            .fieldName(l.shared("dialog.session.namePrefix"))
            .focused($titleFocused)
            .submitLabel(.done)
            .onSubmit(save)
          }
        } header: {
          Text(verbatim: l.shared("dialog.session.namePrefix"))
        }
      }
      .scrollEdgeFade()
      .onAppear { titleFocused = true }
      .navigationTitle(Text(verbatim: l.shared("dialog.rename.title")))
      .navigationBarTitleDisplayModeInline()
      .loadingToast(waiting ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: save) {
            Text(verbatim: l.shared("common.save"))
          }
          .disabled(waiting)
        }
      }
    }
    .dialogFailure($failure)
    .lendingForm(l.shared("dialog.rename.title"), on: client)
    // A session deleted from elsewhere leaves nothing to rename.
    .onChange(of: session == nil) { _, gone in if gone { sheets?.dismiss() } }
  }

  private func save() {
    guard !waiting else { return }
    let name = requested.titleForPrefix(title)
    guard name != requested.title else {
      sheets?.dismiss()
      return
    }
    guard let request = SessionActionRequests.rename(requested, title: name) else { return }
    waiting = true
    Task {
      let reply = await client.submit(
        request.body, title: l.shared(request.failureTitleKey), localizer: l, failure: $failure)
      waiting = false
      if reply != nil { sheets?.dismiss() }
    }
  }
}

// MARK: - Archive

private struct ArchiveSessionSheet: View {
  let client: DeviceClient
  let requested: ControlOutput.Session
  @State private var cleanup: BranchCleanup
  @State private var stopping: ProcessStopping
  @State private var answeredFor: [String]?
  @Environment(\.localizer) private var l

  init(
    client: DeviceClient, requested: ControlOutput.Session, inspection: ControlOutput.Event.SessionBranchesInspected?
  ) {
    self.client = client
    self.requested = requested
    let store = client.store
    _cleanup = State(initialValue: BranchCleanup(items: inspection?.items ?? []))
    _stopping = State(
      initialValue: ProcessStopping(
        trees: inspection?.processes ?? [], isHubSession: { store.sessions[$0]?.kind == .hub }))
    _answeredFor = State(initialValue: inspection == nil ? nil : [requested.id])
  }

  var body: some View {
    let store = client.store
    let session = store.sessions[requested.id] ?? requested
    let withIt = SessionRules.archivedWith(Array(store.sessions.values), owner: requested.id, statuses: store.statuses)
    let ids = [session.id] + withIt.map(\.id)
    ConfirmSheet(
      title: l.shared("dialog.archiveSession.title"),
      subject: l.shared("dialog.archiveSession.subject", l.isolated(SessionFormat.title(session))),
      message: l.shared(
        SessionStatuses.hasBackgroundTasks(session)
          ? "dialog.archiveSession.messageBackground" : "dialog.archiveSession.message"),
      confirmLabel: l.shared(cleanup.forcing ? "dialog.archiveSession.confirmDelete" : "dialog.archiveSession.confirm"),
      destructive: cleanup.forcing,
      holding: answeredFor?.sorted() != ids.sorted() || store.sessions[requested.id] == nil
        || session.locked || session.status == .archived,
      client: client,
      details: (withIt.isEmpty ? [] : [l.shared("dialog.archiveSession.boundHeading", l.number(withIt.count))])
        + sessionLines(withIt, store: store, l) + discardedLines(store: store, ids: ids, l)
        + (cleanup.offered ? [l.shared("dialog.archiveSession.branchesHeading")] : []) + branchLines(cleanup, l)
        + processLines(stopping, l)
    ) {
      if !withIt.isEmpty {
        Section(l.shared("dialog.archiveSession.boundHeading", l.number(withIt.count))) {
          SessionListRows(client: client, sessions: withIt)
        }
      }
      DiscardedMessages(store: store, ids: ids)
      if cleanup.offered {
        Section(l.shared("dialog.archiveSession.branchesHeading")) {
          BranchChoices(cleanup: $cleanup)
        }
      }
      if !stopping.trees.isEmpty {
        Section(l.shared("dialog.archiveSession.processesHeading")) {
          ProcessChoices(stopping: $stopping)
        }
      }
    } onConfirm: {
      guard let current = store.sessions[requested.id], !current.locked, current.status != .archived else {
        return false
      }
      let request = SessionActionRequests.archive(current, cleanup: cleanup, processes: stopping)
      await client.performAndWait(request.body, failureTitle: l.shared(request.failureTitleKey), keepTitle: true)
      // A refusal shows through the error center: the sheet closes either way.
      return true
    }
    .task(id: InspectionKey(ids: ids.sorted())) { await inspect(ids.sorted()) }
  }

  /// Asks what archiving `ids` would find, unless the answer in hand is for exactly these sessions.
  private func inspect(_ ids: [String]) async {
    guard answeredFor?.sorted() != ids else { return }
    let store = client.store
    // A failed inspection grants no extra permission, and leaves the processes listed before it.
    guard
      case .sessionBranchesInspected(let found)? = try? await client.request(
        SessionActionRequests.inspectBranches(ids, withProcesses: true))
    else {
      answeredFor = ids
      cleanup.update(items: [])
      return
    }
    cleanup.update(items: found.items)
    stopping.update(trees: found.processes ?? [], isHubSession: { store.sessions[$0]?.kind == .hub })
    answeredFor = ids
  }
}

/// The two choices over the branches and worktrees an archive or a deletion leaves, each as a switch with its note and
/// the items it covers.
struct BranchChoices: View {
  @Binding var cleanup: BranchCleanup
  @Environment(\.localizer) private var l

  var body: some View {
    if !cleanup.forcible.isEmpty {
      Toggle(isOn: $cleanup.forceRemove) { Text(verbatim: l.app("sessionMenu.forceBranches")) }
      Text(verbatim: l.app("sessionMenu.forceBranchesNote")).font(.footnote).foregroundStyle(.secondary)
      BranchItems(items: cleanup.forcible)
    }
    if !cleanup.locked.isEmpty {
      Toggle(isOn: $cleanup.removeLocked) { Text(verbatim: l.app("sessionMenu.removeLocked")) }
      Text(verbatim: l.app("sessionMenu.removeLockedNote")).font(.footnote).foregroundStyle(.secondary)
      BranchItems(items: cleanup.locked)
    }
  }
}

private struct BranchItems: View {
  let items: [ControlOutput.SessionBranchItem]

  var body: some View {
    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
      let path = item.path.map { WirePath.displayed($0) }
      let branch = item.branch.map { WirePath.displayed($0) }
      Label {
        Text(verbatim: [path, branch].compactMap { $0 }.joined(separator: " "))
          .font(.footnote.monospaced())
          .lineLimit(2)
          .truncationMode(.middle)
      } icon: {
        (item.kind == .worktree ? LucideIcon.folder : .gitBranch).view(size: 16).foregroundStyle(.secondary)
      }
      .labelStyle(.compactInline)
    }
  }
}

/// The processes an archive stops, each a switch that is on while it is stopped; one the daemon says cannot be kept,
/// and a hub session's, stay on and say why.
private struct ProcessChoices: View {
  @Binding var stopping: ProcessStopping
  @Environment(\.localizer) private var l

  var body: some View {
    if !stopping.keepable.isEmpty {
      Text(verbatim: l.shared("dialog.archiveSession.processesStopLead")).font(.footnote).foregroundStyle(.secondary)
      ForEach(stopping.keepable, id: \.id) { tree in
        Toggle(
          isOn: Binding(get: { !stopping.isKept(tree) }, set: { stopping.setKept(tree, !$0) })
        ) {
          ProcessLabel(tree: tree)
        }
      }
    }
    ForEach(stopping.unkeepable, id: \.id) { tree in
      VStack(alignment: .leading, spacing: 2) {
        Toggle(isOn: .constant(true)) { ProcessLabel(tree: tree) }.disabled(true)
        Text(verbatim: l.shared(ProcessStopping.unkeepableMessageKey(tree))).font(.footnote).foregroundStyle(.secondary)
      }
    }
    if !stopping.always.isEmpty {
      Text(verbatim: l.shared("dialog.archiveSession.processesHubLead")).font(.footnote).foregroundStyle(.secondary)
      ForEach(stopping.always, id: \.id) { tree in ProcessLabel(tree: tree) }
    }
  }
}

struct ProcessLabel: View {
  let tree: ControlOutput.ProcessTree

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: tree.command.isEmpty ? tree.id : tree.command).font(.processCommand).lineLimit(2)
      if let cwd = tree.cwd {
        PathText(WirePath.displayed(cwd)).font(.processDetail).foregroundStyle(.secondary)
      }
    }
  }
}

/// `BranchChoices` in words, as a lent dialog says it.
@MainActor
private func branchLines(_ cleanup: BranchCleanup, _ l: Localizer) -> [String] {
  func lines(_ key: String, isOn: Bool, _ items: [ControlOutput.SessionBranchItem]) -> [String] {
    if items.isEmpty { return [] }
    return [lentOption(l.app("sessionMenu.\(key)"), isOn: isOn), l.app("sessionMenu.\(key)Note")]
      + items.map { item in
        [item.path, item.branch].compactMap { $0.map { WirePath.displayed($0) } }.joined(separator: " ")
      }
  }
  return lines("forceBranches", isOn: cleanup.forceRemove, cleanup.forcible)
    + lines("removeLocked", isOn: cleanup.removeLocked, cleanup.locked)
}

/// `ProcessChoices` in words, as a lent dialog says it.
@MainActor
private func processLines(_ stopping: ProcessStopping, _ l: Localizer) -> [String] {
  if stopping.trees.isEmpty { return [] }
  func name(_ tree: ControlOutput.ProcessTree) -> String {
    [tree.command.isEmpty ? tree.id : tree.command, tree.cwd.map { WirePath.displayed($0) }]
      .compactMap { $0 }.joined(separator: " ")
  }
  var lines = [l.shared("dialog.archiveSession.processesHeading")]
  if !stopping.keepable.isEmpty {
    lines.append(l.shared("dialog.archiveSession.processesStopLead"))
    lines += stopping.keepable.map { lentOption(name($0), isOn: !stopping.isKept($0)) }
  }
  lines += stopping.unkeepable.map {
    lentOption(name($0), isOn: true) + " " + l.shared(ProcessStopping.unkeepableMessageKey($0))
  }
  if !stopping.always.isEmpty {
    lines.append(l.shared("dialog.archiveSession.processesHubLead"))
    lines += stopping.always.map(name)
  }
  return lines
}

// MARK: - Delete

/// What a deletion of a set of sessions offers once the daemon has inspected it: the bound branches and worktrees to
/// force, and, while the agent has records of them, the choice of also moving those to the Trash. Asked afresh
/// whenever the set changes; a failed inspection offers nothing extra, and leaves the Trash choice available.
@MainActor
@Observable
final class SessionDeletionOptions {
  var cleanup = BranchCleanup(items: [])
  var records: ControlOutput.SessionRecordPresence = .unknown
  var trash = false
  private(set) var inspectedFor: [String]?

  /// Whether the Trash choice is shown.
  var canTrash: Bool { records != .absent }
  /// Whether the records go to the Trash too: the choice is made and the agent has records.
  var movesRecords: Bool { canTrash && trash }

  func isHolding(_ ids: [String]) -> Bool { inspectedFor?.sorted() != ids.sorted() }

  func inspect(client: DeviceClient, ids: [String]) async {
    async let branches = try? client.request(SessionActionRequests.inspectBranches(ids, withProcesses: false))
    async let presence = try? client.request(SessionActionRequests.inspectRecords(ids))
    if case .sessionBranchesInspected(let found)? = await branches {
      cleanup.update(items: found.items)
    } else {
      cleanup.update(items: [])
    }
    if case .sessionRecordsInspected(let found)? = await presence {
      records = found.presence
    } else {
      records = .unknown
    }
    inspectedFor = ids
  }
}

/// A string of the Trash choice, worded for the daemon's machine (its Trash or its Recycle Bin): the choice's label or
/// its `note`, for a deletion of one session or of `many`.
@MainActor
func sessionTrashString(note: Bool, many: Bool, store: DeviceStore, _ l: Localizer) -> String {
  let host = store.host?.trash == .recycleBin ? "recycleBin" : "trash"
  return l.app("sessionMenu.trashRecords\(many ? "Many" : "")\(note ? "Note" : "").\(host)")
}

/// `DeletionChoices` in words, as a lent dialog says it.
@MainActor
func deletionLines(_ options: SessionDeletionOptions, many: Bool, store: DeviceStore, _ l: Localizer) -> [String] {
  var lines: [String] = []
  if options.cleanup.offered {
    lines = [l.shared("dialog.archiveSession.branchesHeading")] + branchLines(options.cleanup, l)
  }
  if options.canTrash {
    lines.append(lentOption(sessionTrashString(note: false, many: many, store: store, l), isOn: options.trash))
    lines.append(sessionTrashString(note: true, many: many, store: store, l))
  }
  return lines
}

/// The choices of a deletion: the branches and worktrees to force, and moving the agent's records to the Trash.
struct DeletionChoices: View {
  let client: DeviceClient
  @Bindable var options: SessionDeletionOptions
  /// Whether the deletion covers several sessions, which words the Trash choice in the plural.
  var many = false
  @Environment(\.localizer) private var l

  var body: some View {
    if options.cleanup.offered {
      Section(l.shared("dialog.archiveSession.branchesHeading")) { BranchChoices(cleanup: $options.cleanup) }
    }
    if options.canTrash {
      ConfirmationOption(
        label: sessionTrashString(note: false, many: many, store: client.store, l),
        note: sessionTrashString(note: true, many: many, store: client.store, l), isOn: $options.trash)
    }
  }
}

/// `DiscardedMessages` in words, as a lent dialog says it: how many go, not what they hold.
@MainActor
private func discardedLines(store: DeviceStore, ids: [String], _ l: Localizer) -> [String] {
  let count = ids.reduce(0) { $0 + store.queue($1).count }
  return count == 0 ? [] : [l.shared("dialog.session.discardQueued", count)]
}

private struct DiscardedMessages: View {
  let store: DeviceStore
  let ids: [String]
  @Environment(\.localizer) private var l

  var body: some View {
    let messages = ids.flatMap { store.queue($0) }
    if !messages.isEmpty {
      Section(l.shared("queue.label")) {
        Text(verbatim: l.shared("dialog.session.discardQueued", messages.count))
        ForEach(messages, id: \.id) { message in
          HStack {
            ScrollView(.horizontal) {
              QueuedMessageText(
                pieces: MessageSegments.line(message, windows: store.hostPaths.windows), command: message.command
              )
              .fixedSize()
            }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .scrollIndicators(.hidden)
            .scrollEdgeFade(.horizontal, showsIndicators: false)
            let files = MessageSegments.attachmentCount(of: message)
            if files > 0 {
              Label(l.shared("queue.attachments", files), lucide: .paperclip)
                .labelStyle(.compactInline)
                .layoutPriority(1)
            }
          }
          .font(.callout)
        }
      }
    }
  }
}

private struct DeleteUnusedSheet: View {
  let client: DeviceClient
  let requested: ControlOutput.Session
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  private var target: ControlOutput.Session? {
    let sessions = client.store.sessions
    guard let session = sessions[requested.id],
      SessionMenuModel.Removal.shortcut(session: session, sessions: sessions.values) == .delete
    else { return nil }
    return session
  }

  var body: some View {
    ConfirmSheet(
      title: l.shared("dialog.deleteSession.title"),
      subject: l.shared("dialog.deleteSession.subject", l.isolated(SessionFormat.title(target ?? requested))),
      confirmLabel: l.shared("common.delete"), destructive: true, holding: target == nil, client: client,
      details: discardedLines(store: client.store, ids: [requested.id], l)
    ) {
      DiscardedMessages(store: client.store, ids: [requested.id])
    } onConfirm: {
      guard let session = target else { return true }
      SessionSelection.deleteUnused(session, client: client, localizer: l, keepTitle: true)
      return true
    }
    .onChange(of: target == nil, initial: true) { _, gone in
      if gone { sheets?.dismiss() }
    }
  }
}

private struct DeleteSessionSheet: View {
  let client: DeviceClient
  let requested: ControlOutput.Session
  @State private var options = SessionDeletionOptions()
  @Environment(\.localizer) private var l

  var body: some View {
    let store = client.store
    let session = store.sessions[requested.id] ?? requested
    let withIt = SessionRules.boundArchived(Array(store.sessions.values), owner: requested.id)
    let ids = [session.id] + withIt.map(\.id)
    ConfirmSheet(
      title: l.shared("dialog.deleteSession.title"),
      subject: l.shared("dialog.deleteSession.subject", l.isolated(SessionFormat.title(session))),
      message: l.shared("dialog.deleteSession.message"),
      confirmLabel: l.shared(
        options.movesRecords || options.cleanup.forcing ? "dialog.deleteSession.confirmAll" : "common.delete"),
      destructive: true,
      holding: options.isHolding(ids) || store.sessions[requested.id] == nil
        || session.locked || session.status != .archived,
      client: client,
      details: (withIt.isEmpty ? [] : [l.shared("dialog.deleteSession.bound", withIt.count)])
        + sessionLines(withIt, store: store, l) + deletionLines(options, many: !withIt.isEmpty, store: store, l)
    ) {
      if !withIt.isEmpty {
        Section(l.shared("dialog.deleteSession.bound", withIt.count)) {
          SessionListRows(client: client, sessions: withIt)
        }
      }
      DeletionChoices(client: client, options: options, many: !withIt.isEmpty)
    } onConfirm: {
      guard let current = store.sessions[requested.id], !current.locked, current.status == .archived else {
        return false
      }
      let request = SessionActionRequests.delete(current, trashRecords: options.movesRecords, cleanup: options.cleanup)
      await client.performAndWait(request.body, failureTitle: l.shared(request.failureTitleKey), keepTitle: true)
      // A refusal shows through the error center: the sheet closes either way.
      return true
    }
    .task(id: InspectionKey(ids: ids.sorted())) { await options.inspect(client: client, ids: ids.sorted()) }
  }
}

// MARK: - Unbind

extension View {
  /// Asks on the row of `session` whether to unbind it, while `asked` is it and it is still bound. The answer closes
  /// the question, and a refusal is said in the app's error alert.
  func confirmingUnbind(_ asked: Binding<ControlOutput.Session?>, session: ControlOutput.Session, client: DeviceClient)
    -> some View
  {
    modifier(UnbindConfirmation(asked: asked, session: session, client: client))
  }
}

private struct UnbindConfirmation: ViewModifier {
  @Binding var asked: ControlOutput.Session?
  let session: ControlOutput.Session
  let client: DeviceClient
  @Environment(\.localizer) private var l

  func body(content: Content) -> some View {
    let owner = SessionRules.unbindableOwner(of: session.id, in: client.store.sessions)
    content
      .lentConfirmationDialog(
        l.shared("dialog.unbindSession.title"),
        isPresented: Binding(
          get: { asked?.id == session.id && owner != nil }, set: { if !$0, asked?.id == session.id { asked = nil } }),
        on: client, presenting: owner
      ) { owner in
        LentDialog(
          message: [
            l.shared(
              "dialog.unbindSession.subject", l.isolated(SessionFormat.title(session)),
              l.isolated(SessionFormat.title(owner))),
            l.shared("dialog.unbindSession.answersToYouUntilBound"), l.shared("dialog.unbindSession.consequence"),
          ].joined(separator: "\n\n"),
          subject: session.id + " " + owner.id,
          buttons: [
            LentButton(label: l.shared("dialog.unbindSession.confirm"), effect: .confirm) { unbind(from: owner) },
            .dismiss(l.shared("common.cancel")),
          ])
      }
      .countedAsQuestion(asked?.id == session.id && owner != nil)
  }

  private func unbind(from owner: ControlOutput.Session) {
    // Never the binding to another session that took the place of the one asked about.
    guard let current = client.store.sessions[session.id],
      SessionRules.unbindableOwner(of: current.id, in: client.store.sessions)?.id == owner.id
    else { return }
    let request = SessionActionRequests.unbind(current)
    Task {
      await ConfirmedActions.of(client).run(.unbind(session: current.id)) {
        await client.performAndWait(request.body, failureTitle: l.shared(request.failureTitleKey), keepTitle: true)
      }
    }
  }
}
