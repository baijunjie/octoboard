import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The dialogs that add, edit, and remove a project, and confirm its git actions that ask first.
enum ProjectDialogs {
  /// The dialog that adds a project to `workspace`.
  @MainActor
  static func add(client: DeviceClient, workspace: String) -> SheetRoute {
    SheetRoute(id: "add-project") { ProjectDialog(client: client, workspace: workspace, editing: nil) }
  }

  /// The dialog that edits `project`'s name, description, tags and default agent.
  @MainActor
  static func edit(client: DeviceClient, project: ControlOutput.Project) -> SheetRoute {
    SheetRoute(id: "edit-project") { ProjectDialog(client: client, workspace: project.workspaceId, editing: project) }
  }

  /// The confirmation that removes `project`.
  @MainActor
  static func remove(client: DeviceClient, project: ControlOutput.Project, navigation: Binding<NavigationState>)
    -> SheetRoute
  {
    SheetRoute(id: "remove-project") { RemoveProjectDialog(client: client, project: project, navigation: navigation) }
  }
}

/// What the daemon said of the location being typed: the agent a directory or remote is set up for, or why the
/// lookup could not run.
private enum Detection: Equatable {
  case idle
  case checking
  case ready(directoryExists: Bool?)
  case failed(DaemonError)
}

/// The add and edit dialog of a project ("Projects" in `docs/product/projects.md`). The directory is typed or chosen
/// from the daemon host's folders; a single directory's agent is read as its path is entered, a git remote's by
/// probing it, and the fields below lock until the answer for what is entered now has arrived.
struct ProjectDialog: View {
  let client: DeviceClient
  let workspace: String
  let editing: ControlOutput.Project?

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @State private var draft: ProjectDraft
  @State private var read: ProjectDraft
  @State private var versions: [String: Int]
  @State private var detection = Detection.idle
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var followed = EditFollowState()
  @State private var advanced = false
  @State private var gitExpanded = false
  @State private var clock = nowMilliseconds()

  init(client: DeviceClient, workspace: String, editing: ControlOutput.Project?) {
    self.client = client
    self.workspace = workspace
    self.editing = editing
    var initial = editing.map(ProjectDraft.init(editing:)) ?? ProjectDraft()
    if editing == nil { initial.cloneDirectory = client.store.settings?.defaultCloneDir ?? "" }
    _draft = State(initialValue: initial)
    _read = State(initialValue: initial)
    _versions = State(initialValue: editing?.versions ?? [:])
  }

  private var store: DeviceStore { client.store }
  private var errors: ProjectFormErrors { ProjectForm.errors(draft, read: editing == nil ? nil : read) }

  /// Whatever the form asks the daemon about locks the fields below it until the answer has arrived: a failure keeps
  /// them locked, and a git URL is asked about from the first character, so it stays locked while empty too.
  private var locked: Bool {
    guard editing == nil else { return false }
    if draft.source == .git { return !isReady }
    switch detection {
    case .checking, .failed: return true
    default: return false
    }
  }

  private var isReady: Bool {
    if case .ready = detection { return true }
    return false
  }

  private var detectionKey: String {
    guard editing == nil else { return "" }
    switch draft.source {
    case .local where !draft.directory.isEmpty: return "local\n\(draft.directory)"
    case .git where !draft.remoteURL.isEmpty: return "git\n\(draft.remoteURL)"
    default: return ""
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        if editing == nil { sourceSection }
        if editing == nil { locationSection }
        if draft.source != .parent || editing != nil {
          nameSection
          descriptionSection
        }
        TagsField(
          title: l.shared("dialog.project.tags"), addPrompt: l.shared("dialog.project.addTag"),
          emptyPrompt: l.shared("dialog.project.noTags"), tags: $draft.tags, isDisabled: locked, isReadOnly: busy)
        agentSection
        launchSections
      }
      .scrollEdgeFade()
      .background(
        ChangedElsewhereNote(labels: EditedFieldLabels(l: l, providers: store.providers).project(followed.said))
      )
      .navigationTitle(l.shared(editing == nil ? "dialog.project.add" : "dialog.project.edit"))
      .navigationBarTitleDisplayModeInline()
      .loadingToast(busy ? l.shared("common.loading") : nil)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          CloseButton(title: l.shared("common.cancel")) { sheets?.dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: submit) {
            Text(verbatim: l.shared(editing == nil ? "common.add" : "common.save"))
          }
          .disabled(locked)
          .disabled(busy)
        }
      }
    }
    .dialogFailure($failure)
    .lendingForm(l.shared(editing == nil ? "dialog.project.add" : "dialog.project.edit"), on: client)
    .task(id: detectionKey) { await detect() }
    .onChange(of: editing.flatMap { client.store.projects[$0.id] }) { _, stored in
      guard let stored else { return }
      let fields = ProjectForm.follow(&draft, read: &read, versions: &versions, stored: stored)
      followed.followed(fields, busy: busy, versions: stored.versions)
    }
  }

  // MARK: Sections

  private var sourceSection: some View {
    Section {
      LabeledPicker(selection: sourceBinding) {
        Text(verbatim: l.shared("dialog.project.source.local")).tag(ControlInput.ProjectSource.local)
        Text(verbatim: l.shared("dialog.project.source.parent")).tag(ControlInput.ProjectSource.parent)
        Text(verbatim: l.shared("dialog.project.source.git")).tag(ControlInput.ProjectSource.git)
      } label: {
        Text(verbatim: l.shared("dialog.project.source"))
      }
      .disabled(busy)
    }
  }

  private var sourceBinding: Binding<ControlInput.ProjectSource> {
    Binding(get: { draft.source }, set: { draft.changeSource($0) })
  }

  private var locationSection: some View {
    Section {
      if draft.source == .git {
        LabelledField(title: l.shared("dialog.project.repositoryUrl")) {
          PathField(
            label: l.shared("dialog.project.repositoryUrl"), text: $draft.remoteURL,
            prompt: l.shared("dialog.project.urlExample"), isReadOnly: busy)
        }
        if detection == .checking { checking(l.shared("dialog.project.urlChecking")) }
        if case .failed(let error) = detection { detectionFailure(error) }
      }
      let directory = l.shared(draft.source == .git ? "dialog.project.cloneInto" : "dialog.project.directory")
      LabelledField(title: directory) {
        PathField(
          label: directory, text: pathBinding,
          prompt: draft.source == .git
            ? (store.settings?.defaultCloneDir ?? "") : l.shared("dialog.project.directoryExample"),
          isDisabled: draft.source == .git && locked, isReadOnly: busy)
        if attempted, errors.directoryRequired {
          error(l.shared("dialog.project.directoryRequired"))
        }
      }
      NavigationLink {
        DirectoryBrowser(client: client, start: draft.path.isEmpty ? "~" : draft.path) { draft.path = $0 }
      } label: {
        Text(verbatim: l.shared("common.browse"))
      }
      .disabled(busy || (draft.source == .git && locked))
      if draft.source != .git {
        switch detection {
        case .checking: checking(l.shared("dialog.project.pathChecking"))
        case .failed(let error): detectionFailure(error)
        default: EmptyView()
        }
      }
    } footer: {
      if draft.source != .git, case .ready(directoryExists: false) = detection {
        Text(verbatim: l.shared("dialog.project.createEmptyHint"))
      }
    }
  }

  private var pathBinding: Binding<String> {
    Binding(get: { draft.path }, set: { draft.path = $0 })
  }

  private var nameSection: some View {
    Section {
      LockableText(text: $draft.name, locked: busy) { field in
        TextField(
          l.shared("common.name"), text: field,
          prompt: Text(verbatim: namePrompt)
        )
        .fieldName(l.shared("common.name"))
        .disabled(locked)
      }
      if attempted, let name = errors.name { error(nameMessage(name)) }
    } header: {
      Text(verbatim: l.shared("common.name"))
    } footer: {
      if editing == nil {
        Text(verbatim: l.shared("dialog.project.nameHint"))
      }
    }
  }

  private var descriptionSection: some View {
    Section {
      LockableText(text: $draft.description, locked: busy) { field in
        MultilineInput(
          name: l.shared("dialog.project.description"), text: field,
          prompt: l.shared("dialog.project.descriptionPlaceholder"), height: .growing(from: 2)
        )
        .frame(maxWidth: .infinity, alignment: .leading)
        .disabled(locked)
      }
      if attempted, let limit = errors.descriptionTooLong {
        error(l.shared("daemon.field_too_long.description", l.number(limit)))
      }
    } header: {
      Text(verbatim: l.shared("dialog.project.description"))
    } footer: {
      Text(verbatim: l.shared("dialog.project.descriptionNote"))
    }
  }

  private var namePrompt: String {
    if editing != nil { return l.shared("dialog.project.namePlaceholder") }
    return HostPath.projectNameDefault(
      source: draft.source, path: draft.path, remoteURL: draft.remoteURL, paths: store.hostPaths)
      ?? l.shared(draft.source == .git ? "dialog.project.repositoryNameDefault" : "dialog.project.directoryNameDefault")
  }

  private func nameMessage(_ error: ProjectFormErrors.Name) -> String {
    switch error {
    case .required: l.shared("dialog.nameRequired")
    case .tooLong(let limit): l.shared("daemon.field_too_long.name", l.number(limit))
    }
  }

  private var agentSection: some View {
    let current = draft.agent.agentID
    let choices = DialogAgents.choices(
      providers: store.providers, added: store.settings?.addedAgents, availability: store.agentAvailability,
      held: current)
    let workspaceAgent = store.workspaces[workspace].map { $0.projectSessionAgent ?? $0.defaultAgent }
    return Section {
      LabeledPicker(selection: agentBinding, help: detectionHelp) {
        if draft.source == .parent {
          Text(verbatim: l.shared("dialog.project.agentDetect")).tag("detect")
        }
        let inherits = l.shared("dialog.agentSettings.sameAsWorkspace")
        if let workspaceAgent {
          AgentBadgeLabel(
            agent: workspaceAgent, providers: store.providers, inheritance: inherits
          ).option(l).tag("")
        } else {
          Text(verbatim: inherits).tag("")
        }
        ForEach(choices) { choice in
          AgentBadgeLabel(agent: choice.id, providers: store.providers).option(l).tag("agent:\(choice.id)")
        }
      } label: {
        Text(verbatim: l.shared("dialog.project.defaultAgent"))
      }
      .disabled(locked || busy)
    } footer: {
      if draft.source == .parent {
        Text(verbatim: l.shared("dialog.project.agentDetectHint"))
      }
    }
  }

  private var detectionHelp: FieldHelp? {
    guard draft.source == .parent else { return nil }
    var seen = Set<String>()
    let markers = store.providers.flatMap(\.detectionMarkers).filter { seen.insert($0).inserted }
    guard !markers.isEmpty else { return nil }
    return FieldHelp(
      title: l.shared("dialog.project.agentDetectHelp"),
      message: l.shared(
        "dialog.project.agentDetectMechanism",
        values: ["detect": l.shared("dialog.project.agentDetect"), "markers": l.isolatedList(markers)]))
  }

  private var agentBinding: Binding<String> {
    Binding(
      get: {
        switch draft.agent {
        case .sameAsWorkspace: ""
        case .detect: "detect"
        case .agent(let id): "agent:\(id)"
        }
      },
      set: { value in
        if value == "detect" {
          draft.agent = .detect
        } else if value.hasPrefix("agent:") {
          draft.agent = .agent(String(value.dropFirst(6)))
        } else {
          draft.agent = .sameAsWorkspace
        }
      })
  }

  // MARK: Account, launch settings and git workflow

  /// The agent the account and launch settings belong to: the one picked, else the agent "Same as workspace" names; none
  /// under "Detect from files", which stands for a different agent per repository.
  private var settingsAgent: String? {
    switch draft.agent {
    case .detect: nil
    case .agent(let id): id
    case .sameAsWorkspace: store.workspaces[workspace].map { $0.projectSessionAgent ?? $0.defaultAgent }
    }
  }

  @ViewBuilder
  private var launchSections: some View {
    if let agent = settingsAgent, store.provider(agent) != nil {
      accountSection(agent)
      launchSection(agent)
    }
    // The settings come with the snapshot, which every dialog opens after.
    if let global = store.settings?.gitWorkflow {
      GitWorkflowSection(
        global: global, value: $draft.gitWorkflow, expanded: $gitExpanded, isDisabled: locked || busy)
    }
  }

  private func accounts() -> [ControlOutput.Account] { store.settings?.accounts ?? [] }

  private func workspaceAccount(_ agent: String) -> String? {
    guard let owner = store.workspaces[workspace] else { return nil }
    return AccountPickers.stored(owner.accounts[agent] ?? nil, agent: agent, accounts: accounts())
  }

  /// Offered only where there is something to choose between: an agent with no account of its own has the workspace's
  /// reference to inherit and nothing else.
  @ViewBuilder
  private func accountSection(_ agent: String) -> some View {
    if accounts().contains(where: { $0.agent == agent }) {
      let entries =
        store.launchContext(now: clock).groups(defaultName: l.shared("settings.accounts.defaultName"))
        .first { $0.agent == agent }?.entries ?? []
      let picked = AccountPickers.settled(
        ProjectAccounts.account(draft.accounts, agent), agent: agent, accounts: accounts())
      let saved = AccountPickers.settled(
        ProjectAccounts.account(read.accounts, agent), agent: agent, accounts: accounts())
      let offers = AccountPickers.offers(
        entries, key: AccountPickers.projectKey,
        kept: [AccountPickers.projectKey(picked), AccountPickers.projectKey(saved)])
      let workspaceName = entries.first { $0.account == workspaceAccount(agent) }?.name
      Section {
        AccountPickerRow(
          agent: agent, providers: store.providers, offers: offers,
          inherit: [l.shared("dialog.agentSettings.sameAsWorkspace"), workspaceName].compactMap { $0 }
            .joined(separator: " · "),
          selection: Binding(
            get: { AccountPickers.projectKey(picked) },
            set: { draft.accounts[agent] = AccountPickers.projectAccount(key: $0) }))
      }
      .disabled(locked || busy)
    }
  }

  @ViewBuilder
  private func launchSection(_ agent: String) -> some View {
    let display = store.provider(agent)?.modelDisplay
    let own = AgentLaunches.launch(draft.launch, agent)
    let picked = AccountPickers.settled(
      ProjectAccounts.account(draft.accounts, agent), agent: agent, accounts: accounts())
    let inherited =
      store.workspaces[workspace].map {
        LaunchRules.inherited(workspace: $0, project: nil, agent: agent, display: display, projectSession: true)
      } ?? LaunchRules.none
    AdvancedLaunchSection(
      client: client, store: store, agent: agent,
      account: AccountPickers.resolved(picked, workspaceAccount: workspaceAccount(agent)), display: display,
      inherited: inherited, model: LaunchRules.shownModel(display, own.model), effort: own.effort,
      heldSwitches: own.compatibility, followKey: "dialog.agentSettings.sameAsWorkspace", note: nil,
      expanded: $advanced,
      onModel: { AgentLaunches.setModel(&draft.launch, agent: agent, $0) },
      onEffort: { AgentLaunches.setEffort(&draft.launch, agent: agent, $0) },
      onSwitch: { AgentLaunches.setSwitch(&draft.launch, agent: agent, setting: $0, $1) }
    )
    .disabled(locked || busy)
  }

  // MARK: Pieces

  private func error(_ text: String) -> some View {
    Text(verbatim: text).font(.footnote).foregroundStyle(SemanticForeground.fieldError.color)
  }

  private func checking(_ text: String) -> some View {
    HStack(spacing: 8) {
      LoadingIndicator()
      Text(verbatim: text).font(.footnote).foregroundStyle(.secondary)
    }
  }

  private func detectionFailure(_ error: DaemonError) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Group {
        Text(verbatim: l.shared("dialog.project.detectFailedTitle")).font(.footnote.weight(.semibold))
        Text(verbatim: l.sentence(error)).font(.footnote)
      }
      .foregroundStyle(SemanticForeground.dangerText.color)
      FailureDetails(l.unwordedText(error))
    }
  }

  // MARK: Actions

  /// Asks the daemon about the location once it has stayed unchanged for a moment (a repository later than a
  /// directory, since each ask reaches over the network).
  private func detect() async {
    let source = draft.source
    let body: ControlInput.RequestBody
    switch source {
    case .local where !draft.directory.isEmpty: body = .detectDirectoryAgent(.init(path: draft.directory))
    case .git where !draft.remoteURL.isEmpty: body = .probeGitRemote(.init(remoteUrl: draft.remoteURL))
    default:
      detection = .idle
      return
    }
    detection = .checking
    try? await Task.sleep(for: ProjectForm.detectionDelay(source))
    guard !Task.isCancelled else { return }
    do {
      let reply = try await client.request(body)
      guard !Task.isCancelled, case .agentDetected(let detected) = reply else { return }
      detection = .ready(directoryExists: detected.directoryExists)
      // What the form shows is what is stored: the agent found is preselected when it may be picked.
      let pickable = DialogAgents.pickable(
        providers: store.providers, added: store.settings?.addedAgents, availability: store.agentAvailability)
      draft.agent =
        detected.agent.flatMap { pickable.contains($0) ? ProjectAgentChoice.agent($0) : nil } ?? .sameAsWorkspace
    } catch RequestError.daemon(let error) {
      if !Task.isCancelled { detection = .failed(error) }
    } catch {
      if !Task.isCancelled { detection = .idle }
    }
  }

  private func submit() {
    guard !busy else { return }
    attempted = true
    guard errors.isEmpty else { return }
    let body: ControlInput.RequestBody
    if let editing {
      guard
        let update = ProjectForm.updateRequest(draft, read: read, project: editing.id, versions: versions)
      else {
        sheets?.dismiss()
        return
      }
      body = update
    } else {
      body = ProjectForm.addRequest(draft, workspace: workspace)
    }
    busy = true
    Task {
      let reply = await client.submit(
        body, title: l.shared(editing == nil ? "dialog.project.addFailedTitle" : "dialog.project.saveFailedTitle"),
        localizer: l, failure: $failure,
        onRefusal: { error in
          followed.pending.refused(error, current: editing.flatMap { store.projects[$0.id] }?.versions)
        })
      busy = false
      if reply != nil { sheets?.dismiss() }
    }
  }
}

/// Browses the daemon host's directories through `list_dir`: only directories are listed, each marked when it is a git
/// repository. The path the daemon resolves a listing to is what is shown and picked.
struct DirectoryBrowser: View {
  let client: DeviceClient
  let start: String
  var onPick: (String) -> Void

  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @State private var listing: ControlOutput.Event.DirListing?
  @State private var loadFailure: DaemonError?
  @State private var failure: DialogFailure?
  @State private var loading = true

  var body: some View {
    List {
      if let listing {
        Section {
          Text(verbatim: HostPath.display(listing.path, paths: client.store.hostPaths))
            .font(.footnote.monospaced())
            .environment(\.layoutDirection, .leftToRight)
        }
        Section {
          if let parent = HostPath.parent(listing.path, windows: client.store.hostPaths.windows) {
            Button {
              Task { await open(parent) }
            } label: {
              Label {
                Text(verbatim: l.shared("directoryPicker.parent"))
              } icon: {
                LucideIcon.cornerLeftUp.actionIcon().flipsForRightToLeftLayoutDirection(true)
              }
            }
          }
          if listing.entries.isEmpty {
            Label(l.shared("directoryPicker.empty"), lucide: .folderX).foregroundStyle(.secondary)
          }
          ForEach(listing.entries, id: \.path) { entry in
            Button {
              Task { await open(entry.path) }
            } label: {
              // A repository says so in text too, as the desktop's picker marks it, not by its icon alone.
              Label {
                BadgedTitle(title: entry.name, badge: entry.isGitRepo ? "git" : nil)
              } icon: {
                Image(lucide: .folder)
              }
              .labelStyle(PrimaryIconLabelStyle())
              .foregroundStyle(.primary)
            }
          }
        } header: {
          Text(verbatim: l.shared("directoryPicker.subdirectories"))
        } footer: {
          if listing.entries.isEmpty {
            Text(verbatim: l.emptyMessage("browser.select"))
          }
        }
      } else if loading {
        LoadingIndicator().frame(maxWidth: .infinity)
      } else if let loadFailure {
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: "\(l.shared("directoryPicker.failed"))\n\(l.sentence(loadFailure))").foregroundStyle(
            SemanticForeground.dangerText.color)
          FailureDetails(l.unwordedText(loadFailure))
        }
      }
    }
    .scrollEdgeFade()
    .navigationTitle(l.shared("common.browse"))
    .navigationBarTitleDisplayModeInline()
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button(l.shared("directoryPicker.select")) {
          if let listing {
            onPick(listing.path)
            dismiss()
          }
        }
        .disabled(listing == nil)
      }
    }
    .dialogFailure($failure)
    .task { await open(start, initial: true) }
  }

  /// Lists `path`. The listing that opens the browser shows its failure in place; one the user starts is a failure of
  /// their own action, and the browser stays as it was.
  private func open(_ path: String, initial: Bool = false) async {
    do {
      let reply = try await client.request(.listDir(.init(path: path)))
      if case .dirListing(let found) = reply {
        listing = found
        loadFailure = nil
      }
    } catch RequestError.daemon(let error) {
      if initial {
        loadFailure = error
      } else {
        failure = DialogFailure(
          title: l.shared("directoryPicker.navigationFailedTitle"), error: error)
      }
    } catch {
    }
    loading = false
  }
}
