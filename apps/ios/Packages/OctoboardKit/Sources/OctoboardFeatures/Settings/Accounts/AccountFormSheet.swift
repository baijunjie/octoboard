import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Adds an account, or edits an account's name and config directory, or renames an agent's default account
/// (`AccountDialog.tsx`). The agent is chosen only when adding: a directory belongs to one agent's layout, so an
/// existing account never changes it. The default account has no directory to edit and takes a blank name as clearing
/// it. The directory a new account starts with is the provider's own, numbered past the ones taken. An edit sends only
/// the fields the user changed, based on the versions the form read, and follows what another client changed meanwhile.
struct AccountFormSheet: View {
  let client: DeviceClient
  var agent: String
  var route: AccountFormRoute
  var onClose: () -> Void

  @Environment(\.localizer) private var l
  @State private var chosenAgent: String
  @State private var draft: AccountForm.Draft
  @State private var read: AccountForm.Draft
  @State private var versions: [String: Int]
  @State private var proposed: String?
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var followed = EditFollowState()

  init(client: DeviceClient, agent: String, route: AccountFormRoute, onClose: @escaping () -> Void) {
    self.client = client
    self.agent = agent
    self.route = route
    self.onClose = onClose
    _chosenAgent = State(initialValue: agent)
    var initial = AccountForm.Draft(name: "", configDir: "")
    var current: [String: Int] = [:]
    switch route {
    case .edit(let id):
      if let stored = client.store.settings?.accounts.first(where: { $0.id == id }) {
        initial = AccountForm.Draft(stored)
        current = stored.versions
      }
    case .renameDefault:
      initial.name = client.store.settings?.defaultAccountNames[agent] ?? ""
    case .create: break
    }
    _draft = State(initialValue: initial)
    _read = State(initialValue: initial)
    _versions = State(initialValue: current)
  }

  private var store: DeviceStore { client.store }
  private var editing: ControlOutput.Account? {
    if case .edit(let id) = route { store.settings?.accounts.first { $0.id == id } } else { nil }
  }
  private var renamesDefault: Bool { route == .renameDefault }
  private var accounts: [ControlOutput.Account] { store.settings?.accounts ?? [] }

  private var configDir: String { draft.configDir.isEmpty && route == .create ? (proposed ?? "") : draft.configDir }

  private var collision: AccountForm.Collision? {
    if renamesDefault && draft.name.trimmingCharacters(in: .whitespaces).isEmpty { return nil }
    let defaultName = AccountRecords.defaultName(
      store.settings, agent: chosenAgent, fallback: l.shared("settings.accounts.defaultName"))
    return AccountForm.collision(
      draft.name, agent: chosenAgent, accounts: accounts, defaultName: renamesDefault ? nil : defaultName,
      editing: editing?.id)
  }

  private var nameError: String? {
    if draft.name.isEmpty && !renamesDefault { return l.shared("dialog.nameRequired") }
    let agentName = l.providerLabel(chosenAgent, store.providers)
    switch collision {
    case .account(let name)?: return l.shared("settings.accounts.nameTaken", l.isolated(agentName), l.isolated(name))
    case .defaultAccount(let name)?:
      return l.shared("settings.accounts.nameTakenDefault", l.isolated(name), l.isolated(agentName))
    case .reserved(let name)?:
      return l.shared("settings.accounts.nameReserved", l.isolated(name), l.isolated(agentName))
    case nil: return nil
    }
  }

  private var directoryError: Bool {
    !renamesDefault && !AccountForm.isAbsoluteOrHome(configDir, paths: store.hostPaths)
  }

  private var title: String {
    switch route {
    case .create: l.shared("settings.accounts.add")
    case .edit: l.shared("settings.accounts.dialog.edit")
    case .renameDefault: l.shared("settings.accounts.dialog.renameDefault")
    }
  }

  var body: some View {
    let providers = store.providers
    AccountsSheet(
      title: title, confirmLabel: l.shared(route == .create ? "common.add" : "common.save"), confirmDisabled: busy,
      dismissLabel: l.shared("common.cancel"), onDismiss: onClose, onConfirm: submit
    ) {
      Section {
        if route == .create {
          Picker(l.shared("settings.accounts.agent"), selection: $chosenAgent) {
            ForEach(
              AccountCapabilities.addingAccounts(
                AgentList.listed(added: store.settings?.addedAgents, providers: providers), providers: providers),
              id: \.self
            ) { id in
              Text(verbatim: agentOption(id)).tag(id)
            }
          }
        } else {
          Text(verbatim: subject).font(.footnote).foregroundStyle(.secondary)
        }
        LockableText(text: $draft.name, locked: busy) { field in
          TextField(
            l.shared("common.name"), text: field,
            prompt: Text(
              verbatim: l.shared(renamesDefault ? "settings.accounts.defaultName" : "settings.accounts.nameExample"))
          )
          .fieldName(l.shared("common.name"))
        }
        if attempted, let nameError { FormError(text: nameError) }
        if renamesDefault { Footnote(text: l.shared("settings.accounts.defaultNameHint")) }
      }
      if !renamesDefault {
        Section {
          HStack {
            PathField(
              label: l.shared("settings.accounts.configDir"), text: dirBinding,
              prompt: AccountForm.defaultConfigDir(store.provider(chosenAgent)) ?? "")
            NavigationLink {
              DirectoryBrowser(client: client, start: configDir.isEmpty ? "~" : configDir) { draft.configDir = $0 }
            } label: {
              Text(verbatim: l.shared("common.browse")).foregroundStyle(.tint)
            }
            .fixedSize()
          }
          if attempted, directoryError {
            FormError(text: l.shared("settings.accounts.dirNotAbsolute", l.isolated("~")))
          }
          Footnote(
            text: ProviderCopy.text(l, "provider.\(chosenAgent).dirHint") ?? l.shared("settings.accounts.dirHint"))
        }
      }
    }
    .dialogFailure($failure)
    .task { await propose() }
    .onChange(of: editing) { _, stored in
      guard let stored else { return }
      let fields = AccountForm.follow(&draft, read: &read, versions: &versions, stored: stored)
      followed.followed(fields, busy: busy, versions: stored.versions)
    }
  }

  private var dirBinding: Binding<String> {
    Binding(get: { configDir }, set: { draft.configDir = $0 })
  }

  private var subject: String {
    let agentName = l.providerLabel(agent, store.providers)
    if renamesDefault { return l.shared("settings.accounts.dialog.renameDefaultSubject", l.isolated(agentName)) }
    return l.shared(
      "settings.accounts.dialog.editSubject", l.isolated(agentName), l.isolated(editing?.name ?? read.name))
  }

  private func agentOption(_ id: String) -> String {
    let label = l.providerLabel(id, store.providers)
    return AgentList.isUnavailable(store.agentAvailability, id)
      ? "\(l.isolated(label)) · \(l.shared("agents.badge.notInstalled"))" : label
  }

  /// The directory a new account starts with: the provider's own, numbered past every directory already taken, read
  /// from the host's home directory, the accounts and the agents' default directories.
  private func propose() async {
    guard route == .create, let base = AccountForm.defaultConfigDir(store.provider(chosenAgent)) else { return }
    guard let reply = try? await client.request(.listDir(.init(path: "~"))), case .dirListing(let listing) = reply
    else {
      return
    }
    let occupied =
      listing.entries.map(\.path) + accounts.map(\.configDir) + store.agentAvailability.compactMap(\.defaultAccountDir)
    proposed = AccountForm.nextConfigDir(base: base, occupied: occupied, paths: store.hostPaths)
  }

  private func submit() {
    attempted = true
    guard nameError == nil, !directoryError else { return }
    var final = draft
    final.configDir = configDir
    let body: ControlInput.RequestBody
    switch route {
    case .create: body = AccountForm.create(agent: chosenAgent, final)
    case .renameDefault: body = AccountForm.renameDefault(agent: agent, name: final.name)
    case .edit(let id):
      guard let update = AccountForm.update(account: id, draft: final, read: read, versions: versions) else {
        onClose()
        return
      }
      body = update
    }
    busy = true
    Task {
      let reply = await client.submit(
        body,
        title: l.shared(
          route == .create ? "settings.accounts.dialog.addFailedTitle" : "settings.accounts.dialog.saveFailedTitle"),
        localizer: l, failure: $failure,
        // Renaming the default account writes the application's own data, as the desktop's `AccountDialog` says.
        recovery: route == .renameDefault ? l.appDataRecovery : { _ in nil },
        onRefusal: { error in followed.pending.refused(error, current: editing?.versions) })
      busy = false
      if reply != nil { onClose() }
    }
  }
}
