import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Users can read, edit, delete and add entries shared by hub or project sessions (see `docs/product/memory.md`).
/// Like the desktop window's `dialogs/memory/`, the list follows changes while it is open.
public enum MemoryDialogs {
  @MainActor
  public static func workspace(
    client: DeviceClient, navigation: Binding<NavigationState>, workspace: ControlOutput.Workspace
  ) -> SheetRoute {
    SheetRoute(id: "memory") {
      MemoryScreen(client: client, navigation: navigation, target: .workspace(workspace.id), owner: workspace.id)
    }
  }

  @MainActor
  public static func project(client: DeviceClient, navigation: Binding<NavigationState>, project: ControlOutput.Project)
    -> SheetRoute
  {
    SheetRoute(id: "memory") {
      MemoryScreen(client: client, navigation: navigation, target: MemoryTarget(project), owner: project.id)
    }
  }
}

/// A place in the memory's navigation stack.
private enum MemoryRoute: Hashable {
  case entry(String)
  case edit(String)
  case add
}

struct MemoryScreen: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  /// The workspace or project whose name the screen shows, as it is now.
  let owner: String
  @State private var model: MemoryModel

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var path: [MemoryRoute] = []
  @State private var deleting: ControlOutput.MemoryIndexEntry?
  @State private var deletingAll = false
  @State private var failure: DialogFailure?
  /// The entry being read before its screen opens.
  @State private var opening: String?

  init(client: DeviceClient, navigation: Binding<NavigationState>, target: MemoryTarget, owner: String) {
    self.client = client
    _navigation = navigation
    self.owner = owner
    _model = State(initialValue: MemoryModel(target: target))
  }

  private var isWorkspace: Bool { model.target.flagsLocal }
  private var full: Bool { model.memory.index.count >= MemoryRules.maxEntries }
  private var canAdd: Bool { model.status == .ready && !full }
  private var fullReason: String { l.shared("memory.fullReason", String(MemoryRules.maxEntries)) }

  private var name: String {
    (isWorkspace ? client.store.workspaces[owner]?.name : client.store.projects[owner]?.name) ?? ""
  }

  var body: some View {
    NavigationStack(path: $path) {
      content
        .groupedPageBackground()
        .navigationTitle(Text(verbatim: l.shared(isWorkspace ? "memory.title" : "memory.project.title")))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            CloseButton { sheets?.dismiss() }
          }
          ToolbarItem(placement: .primaryAction) {
            Menu {
              Button(action: addEntry) {
                Label(l.shared("memory.add"), lucide: .plus)
              }
              .disabled(!canAdd)
              if full {
                // Why Add entry is unavailable.
                Text(verbatim: fullReason)
              }
              Button(role: .destructive) {
                deletingAll = true
              } label: {
                Label(l.shared("memory.deleteAll"), lucide: .trash2)
              }
              .tint(.red)
              .disabled(model.memory.index.isEmpty || confirmed.isRunning(.deleteAllMemories(model.target)))
            } label: {
              Label(l.app("common.more"), lucide: .ellipsisVertical)
            }
          }
        }
        .navigationDestination(for: MemoryRoute.self) { route in
          switch route {
          case .entry(let id):
            MemoryEntryScreen(
              client: client, model: model, id: id, onEdit: { path.append(.edit(id)) }, onSelectSession: selectSource)
          case .edit(let id):
            MemoryFormScreen(client: client, model: model, editing: id)
          case .add:
            MemoryFormScreen(client: client, model: model, editing: nil)
          }
        }
    }
    .task { await model.follow(client) }
    .typeToConfirmDeletion(
      isPresented: $deletingAll, on: client, title: l.shared("memory.deleteAll.title"),
      confirmLabel: l.shared("memory.deleteAll"),
      message: l.shared(
        isWorkspace ? "memory.deleteAll.subject" : "memory.project.deleteAll.subject", l.isolated(name)) + "\n"
        + l.shared(isWorkspace ? "memory.deleteAll.message" : "memory.project.deleteAll.message")
    ) {
      send(.deleteAllMemories(model.target), model.target.deleteAll, title: l.shared("memory.deleteAll.failedTitle"))
    }
    .dialogFailure($failure)
  }

  @ViewBuilder private var content: some View {
    switch model.status {
    case .loading:
      LoadingIndicator(l.shared("memory.loading"))
    case .failed:
      ContentUnavailableView {
        Label(l.shared("memory.loadFailed.title"), lucide: .circleAlert)
      } description: {
        Text(verbatim: model.failure.map { l.sentence($0) } ?? l.shared("connection.disconnected"))
        FailureDetails(model.failure.flatMap { l.unwordedText($0) })?.inUnavailableView()
      } actions: {
        Button(l.shared("error.tryAgain")) { Task { await model.list(client) } }
      }
    case .ready:
      if model.memory.index.isEmpty {
        EmptyStateView(
          lucide: .brain, title: Text(verbatim: l.shared("memory.empty.title")),
          message: Text(
            verbatim: l.shared(
              isWorkspace ? "memory.empty.description" : "memory.project.empty.description", l.isolated(name)))
        ) {
          EmptyStateActionButton(action: addEntry) {
            Label(l.shared("memory.add"), lucide: .plus)
          }
          .disabled(!canAdd)
        }
      } else {
        entries
      }
    }
  }

  private var entries: some View {
    List {
      Section {
        ForEach(model.memory.index, id: \.id) { line in
          HStack {
            Button {
              open(line.id, .entry(line.id))
            } label: {
              HStack {
                MemoryRow(client: client, line: line, flagged: isWorkspace)
                if opening == line.id {
                  Spacer(minLength: 8)
                  LoadingIndicator.inline()
                }
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(Rectangle())
            }
            .foregroundStyle(.primary)
            Menu {
              actions(line)
            } label: {
              ListActionIcon.more
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(Text(verbatim: l.app("common.more")))
            .accessibilityValue(Text(verbatim: line.summary))
          }
          .contextMenu { actions(line) }
          .deleteSwipe(l.shared("common.delete"), available: !confirmed.isRunning(.deleteMemory(line.id))) {
            deleting = line
          }
          .memoryDeletion(
            presented: $deleting.presentingQuestion(about: line, by: \.id), client: client, summary: line.summary,
            workspace: isWorkspace, localizer: l
          ) {
            send(.deleteMemory(line.id), model.target.delete(line.id), title: l.shared("memory.delete.failedTitle"))
          }
        }
      } header: {
        intro
      } footer: {
        // The plural follows the limit, which the noun goes with ("1 of 200 entries").
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: l.shared("memory.count", l.number(model.memory.index.count), MemoryRules.maxEntries))
            .monospacedDigit()
          if full { Text(verbatim: fullReason) }
        }
      }
    }
    .scrollEdgeFade()
  }

  private func selectSource(_ session: ControlOutput.Session) {
    sheets?.dismiss()
    SessionSelection.select(session, client: client, navigation: $navigation, localizer: l, resume: false)
  }

  @ViewBuilder private func actions(_ line: ControlOutput.MemoryIndexEntry) -> some View {
    Button {
      open(line.id, .edit(line.id))
    } label: {
      Label(l.shared("common.edit"), lucide: .pencil)
    }
    if let source = line.creatorSessionId, let session = client.store.sessions[source] {
      Button {
        selectSource(session)
      } label: {
        Label(l.shared(session.status == .archived ? "memory.sourceHistory" : "memory.openSource"), lucide: .clock)
      }
    }
    Divider()
    Button(role: .destructive) {
      deleting = line
    } label: {
      Label(l.shared("common.delete"), lucide: .trash2)
    }
    .tint(.red)
    .disabled(confirmed.isRunning(.deleteMemory(line.id)))
  }

  private func addEntry() {
    guard canAdd else { return }
    path.append(.add)
  }

  private var intro: SectionHint {
    SectionHint(l.shared(isWorkspace ? "memory.intro" : "memory.project.intro", l.isolated(name)))
  }

  /// Reads the entry before its screen opens, so it has its content from the start; the row shows it is opening, and
  /// another press waits for it.
  private func open(_ id: String, _ route: MemoryRoute) {
    guard opening == nil else { return }
    opening = id
    Task {
      defer { opening = nil }
      do {
        try await model.read(id, client: client)
        path.append(route)
      } catch {
        failure = l.failure(error, title: l.shared("memory.openFailedTitle"))
      }
    }
  }

  private var confirmed: ConfirmedActions { ConfirmedActions.of(client) }

  private func send(_ action: ConfirmedActions.Action, _ body: ControlInput.RequestBody, title: String) {
    Task {
      await confirmed.run(action) {
        do {
          _ = try await client.request(body)
        } catch {
          failure = l.failure(error, title: title)
        }
      }
    }
  }
}

private extension View {
  func memoryDeletion(
    presented: Binding<Bool>, client: DeviceClient, summary: String, workspace: Bool, localizer l: Localizer,
    confirm: @escaping @MainActor () -> Void
  ) -> some View {
    self.lentConfirmationDialog(l.shared("memory.delete.title"), isPresented: presented, on: client) {
      LentDialog(
        message: l.shared("memory.delete.subject", l.isolated(summary)) + "\n"
          + l.shared(workspace ? "memory.delete.message" : "memory.project.delete.message"),
        buttons: [
          LentButton(label: l.shared("common.delete"), role: .destructive, effect: .destroy, action: confirm),
          .dismiss(l.shared("common.cancel")),
        ])
    }
  }
}

/// One line of a memory: its summary, the This machine only tag where the entry has it, and when and by whom it was
/// last updated.
private struct MemoryRow: View {
  let client: DeviceClient
  let line: ControlOutput.MemoryIndexEntry
  let flagged: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack {
        Text(verbatim: line.summary).fontWeight(.medium).lineLimit(1)
        if flagged && line.local { LocalTag() }
      }
      MemoryUpdatedText(client: client, updatedAt: line.updatedAt, writer: line.updatedBy)
        .font(.caption)
        .foregroundStyle(.secondary)
    }
  }
}

private struct LocalTag: View {
  @Environment(\.localizer) private var l

  var body: some View {
    SoftBadge(l.shared("memory.local"))
  }
}

/// When an entry was last updated and by whom, kept current as time passes: "Updated 5 minutes ago by Codex", "… by an
/// agent" for an agent the phone cannot name, "… by you", and "Updated just now …" within the first minute; a writer of
/// a kind this build does not know is left out, with the "by".
struct MemoryUpdatedText: View {
  let client: DeviceClient
  let updatedAt: Int
  let writer: ControlOutput.MemoryWriter
  @Environment(\.localizer) private var l

  var body: some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      Text(verbatim: text(now: context.date))
    }
  }

  private func text(now: Date) -> String {
    let justNow = abs(now.timeIntervalSince(Date(epochMilliseconds: updatedAt))) < 60
    let time = RelativeTime.text(updatedAt, now: now, l)
    let shown = MemoryRules.Writer(writer)
    var agent: String?
    if case .agent(let id?) = shown, client.store.provider(id) != nil || l.hasShared("provider.\(id).label") {
      agent = l.isolated(l.providerLabel(id, client.store.providers))
    }
    switch shown {
    case .user:
      return justNow ? l.shared("memory.updatedNowByUser") : l.shared("memory.updatedByUser", time)
    case .agent:
      if let agent {
        return justNow
          ? l.shared("memory.updatedNowByNamedAgent", agent)
          : l.shared("memory.updatedByNamedAgent", time, agent)
      }
      return justNow ? l.shared("memory.updatedNowByAgent") : l.shared("memory.updatedByAgent", time)
    case .unknown:
      return justNow ? l.shared("memory.updatedNow") : l.shared("memory.updated", time)
    }
  }
}

/// An entry in full: its summary, the This machine only tag, when and by whom it was last updated, and its content.
/// Read from the model as it stands, so a session's save shows at once, and a deletion says so and leaves nothing to
/// edit.
private struct MemoryEntryScreen: View {
  let client: DeviceClient
  let model: MemoryModel
  let id: String
  var onEdit: () -> Void
  var onSelectSession: (ControlOutput.Session) -> Void
  @Environment(\.localizer) private var l

  @Environment(\.dismiss) private var dismiss
  @State private var deleting = false
  @State private var failure: DialogFailure?

  private func deleteEntry() {
    Task {
      await ConfirmedActions.of(client).run(.deleteMemory(id)) {
        do {
          _ = try await client.request(model.target.delete(id))
          dismiss()
        } catch {
          failure = l.failure(error, title: l.shared("memory.delete.failedTitle"))
        }
      }
    }
  }

  var body: some View {
    let entry = model.memory.contents[id]
    Form {
      if let entry {
        Section {
          VStack(alignment: .leading, spacing: 4) {
            BadgedTitle(
              title: entry.summary, badge: model.target.flagsLocal && entry.local ? l.shared("memory.local") : nil
            )
            .font(.headline)
            .accessibilityAddTraits(.isHeader)
            MemoryUpdatedText(client: client, updatedAt: entry.updatedAt, writer: entry.updatedBy)
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
        }
        Section(l.shared("memory.field.content")) {
          Text(verbatim: entry.content).textSelection(.enabled)
        }
        Section {
          if let source = entry.creatorSessionId, let session = client.store.sessions[source] {
            Button(l.shared(session.status == .archived ? "memory.sourceHistory" : "memory.openSource")) {
              onSelectSession(session)
            }
          }
          Button(l.shared("common.delete"), role: .destructive) { deleting = true }
            .disabled(ConfirmedActions.of(client).isRunning(.deleteMemory(id)))
            .memoryDeletion(
              presented: $deleting, client: client, summary: entry.summary, workspace: model.target.flagsLocal,
              localizer: l
            ) { deleteEntry() }
        }
      } else {
        Text(verbatim: l.shared("memory.entryDeleted")).foregroundStyle(.secondary)
      }
    }
    .scrollEdgeFade()
    .dialogFailure($failure)
    .navigationTitle(Text(verbatim: entry == nil ? l.shared("memory.entry.viewTitle") : ""))
    .navigationBarTitleDisplayModeInline()
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button(l.shared("common.edit"), action: onEdit).disabled(entry == nil)
      }
    }
  }
}

/// The form that adds an entry or edits one, ported from the desktop window's `MemoryFormDialog.tsx`. An edit is
/// checked against the version of the entry the form read, so nothing is overwritten unseen. A change of the entry
/// arriving while the form is open, or read again after the daemon refused a save because the entry changed, puts back
/// only the fields the other side changed, keeps the rest of the user's typing, and says which of their edits were
/// replaced. An entry deleted while the form is open says so and cannot be saved. Leaving with changes not saved asks
/// first.
private struct MemoryFormScreen: View {
  let client: DeviceClient
  let model: MemoryModel
  let editing: String?

  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @State private var edit = MemoryEdit(entry: nil)
  @State private var loaded = false
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?
  /// The labels of the fields whose edits a change made elsewhere replaced, said to assistive technology.
  @State private var said: [String] = []

  var body: some View {
    let live = editing.flatMap { model.memory.contents[$0] }
    let deleted = editing != nil && live == nil && loaded
    let values = edit.values
    let summaryError =
      MemoryRules.isValidSummary(values.summary)
      ? nil : l.shared("daemon.invalid_memory_summary", String(MemoryRules.maxSummaryCharacters))
    let bytes = MemoryRules.contentBytes(values.content)
    let contentError =
      !MemoryRules.hasContent(values.content)
      ? l.shared("daemon.memory_content_empty")
      : bytes > MemoryRules.maxContentBytes
        ? l.shared("daemon.memory_content_too_long", String(bytes), String(MemoryRules.maxContentBytes)) : nil
    let full = editing == nil && model.memory.index.count >= MemoryRules.maxEntries
    Form {
      if deleted {
        Section { Text(verbatim: l.shared("memory.entryDeleted")).foregroundStyle(.secondary) }
      }
      if full && attempted {
        Section {
          Text(verbatim: l.shared("daemon.memory_full", String(MemoryRules.maxEntries))).foregroundStyle(
            SemanticForeground.fieldError.color)
        }
      }
      Section {
        TextField(
          text: $edit.values.summary,
          prompt: Text(verbatim: l.shared("memory.field.summaryPlaceholder"))
        ) {
          Text(verbatim: l.shared("memory.field.summary"))
        }
        .fieldName(l.shared("memory.field.summary"))
      } header: {
        Text(verbatim: l.shared("memory.field.summary"))
      } footer: {
        if attempted, let summaryError {
          Text(verbatim: summaryError).foregroundStyle(SemanticForeground.fieldError.color)
        } else {
          Text(verbatim: l.shared("memory.field.summaryNote"))
        }
      }
      Section {
        MultilineInput(
          name: l.shared("memory.field.content"), text: $edit.values.content,
          prompt: l.shared(
            model.target.flagsLocal ? "memory.field.contentPlaceholder" : "memory.project.field.contentPlaceholder"),
          height: .lines(6...20))
      } header: {
        Text(verbatim: l.shared("memory.field.content"))
      } footer: {
        if attempted, let contentError {
          Text(verbatim: contentError).foregroundStyle(SemanticForeground.fieldError.color)
        } else {
          Text(verbatim: l.shared("memory.field.contentNote", String(MemoryRules.maxContentBytes)))
        }
      }
      if model.target.flagsLocal {
        Section {
          Toggle(isOn: $edit.values.local) { Text(verbatim: l.shared("memory.field.local")) }
        } footer: {
          Text(verbatim: l.shared("memory.field.localNote"))
        }
      }
    }
    .scrollEdgeFade()
    .navigationTitle(Text(verbatim: l.shared(editing == nil ? "memory.entry.addTitle" : "memory.entry.editTitle")))
    .navigationBarTitleDisplayModeInline()
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button(l.shared(editing == nil ? "common.add" : "common.save")) {
          attempted = true
          guard summaryError == nil, contentError == nil, !full else { return }
          save()
        }
        .disabled(busy || deleted)
      }
    }
    .confirmingUnsavedChanges(edit.edited && !deleted, busy: busy)
    .background(ChangedElsewhereNote(labels: said))
    .dialogFailure($failure)
    .lendingForm(l.shared(editing == nil ? "memory.entry.addTitle" : "memory.entry.editTitle"), on: client)
    .onAppear {
      guard !loaded else { return }
      loaded = true
      edit = MemoryEdit(entry: live)
    }
    .onChange(of: live) { _, entry in
      if let entry { follow(entry, say: !busy) }
    }
  }

  /// Takes the entry as it now stands, and where `say` notes the user's edits it replaced to be announced. Nothing is
  /// said while a save is out, or for the read after a refusal, whose alert speaks for it.
  private func follow(_ entry: ControlOutput.MemoryEntry, say: Bool) {
    let replaced = edit.follow(entry).map { l.shared($0.labelKey) }
    guard say else { return }
    said += replaced.filter { !said.contains($0) }
  }

  private func save() {
    let values = edit.values
    let request = model.target.save(
      summary: values.summary, content: values.content, local: values.local,
      editing: editing.flatMap { id in edit.version.map { (id, $0) } })
    busy = true
    Task {
      defer { busy = false }
      do {
        _ = try await client.request(request)
        dismiss()
      } catch {
        failure = l.failure(error, title: l.shared("memory.saveFailedTitle"))
        // The entry was saved since the form read it: the fields it changed take its values, as a change heard while
        // the form is open does.
        if case .daemon(let refusal)? = error as? RequestError, refusal.code == "memory_changed", let editing,
          let entry = try? await model.read(editing, client: client, fresh: true)
        {
          follow(entry, say: false)
        }
      }
    }
  }
}
