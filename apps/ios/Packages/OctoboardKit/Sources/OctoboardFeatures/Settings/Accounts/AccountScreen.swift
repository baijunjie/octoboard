import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What the account form is for.
enum AccountFormRoute: Identifiable, Equatable {
  case create
  case edit(String)
  case renameDefault

  var id: String {
    switch self {
    case .create: "create"
    case .edit(let account): "edit:\(account)"
    case .renameDefault: "rename-default"
    }
  }
}

/// An account in an agent's list (`account` nil for the agent's default account): its name, plan and email, and whether
/// it is turned off, signed out or logged in; a swipe offers Log in where its provider has a login flow
/// (`AccountsTable.tsx`).
struct AgentAccountRow: View {
  let client: DeviceClient
  var agent: String
  var account: String?
  var onLogin: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let facts = AccountFacts(client: client, agent: agent, account: account, l: l)
    NavigationLink {
      AccountScreen(client: client, agent: agent, account: account)
    } label: {
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text(verbatim: facts.name)
          if let plan = facts.plan {
            SoftBadge(plan)
          }
        }
        if let email = facts.email { Footnote(text: email) }
        if let status = facts.status { Footnote(text: status, tone: facts.warns ? .primary : .secondary) }
      }
    }
    .swipeActions(edge: .trailing) {
      if !facts.disabled && !facts.loggingIn
        && AccountCapabilities.offersLoginFlow(client.store.providers, agent: agent)
      {
        Button(l.shared("settings.accounts.login"), action: onLogin).tint(.accentColor)
      }
    }
  }
}

/// What the stored records and the last quota reading say of an account, worded for a row or a heading.
struct AccountFacts {
  var name: String
  var plan: String?
  var email: String?
  var disabled: Bool
  var loginState: AccountRecords.LoginState?
  var loggingIn: Bool
  /// Turned off, else logged in or out as the reading says; nothing while that is not known.
  var status: String?

  @MainActor
  init(client: DeviceClient, agent: String, account: String?, l: Localizer) {
    let store = client.store
    let stored = account.flatMap { id in store.settings?.accounts.first { $0.id == id } }
    name =
      stored?.name
      ?? AccountRecords.defaultName(store.settings, agent: agent, fallback: l.shared("settings.accounts.defaultName"))
    let read = AccountRecords.quota(store.accountQuotas, agent: agent, account: account)
    // Of a provider with no plan quota, only what the sign-in reading says counts.
    let quota =
      QuotaListing.hasPlanQuota(store.providers, agent: agent) ? read : QuotaListing.signInReading(read).quota
    plan = quota?.plan.map(ProviderSettings.words)
    email = quota?.email
    disabled = AccountRecords.isDisabled(store.settings, agent: agent, account: account)
    loginState = AccountRecords.loginState(quota)
    loggingIn = AccountRecords.isActive(AccountRecords.login(in: store, agent: agent, account: account))
    status =
      disabled
      ? l.shared("settings.accounts.disabledState")
      : loginState.map { l.shared($0 == .loggedIn ? "settings.accounts.loggedIn" : "settings.accounts.notLoggedIn") }
  }

  var warns: Bool { loginState == .notLoggedIn && !disabled }
}

/// One account in full (`account` nil for the agent's default account): what its row shows and leaves out, the switches
/// that apply to it, its connectors and MCP servers, and the means to log it in, edit, rename, move or remove it. Where
/// its provider has no login flow (`capabilities.login_flow`) Log in is not offered, and an account that reads as not
/// logged in says how to log in with the agent's own command instead (`SignInHint`). The desktop window spreads these
/// over the row's menu and the account's details and settings dialogs (`AccountDetailsDialog.tsx`,
/// `AccountSettingsDialog.tsx`, `AccountDisableSwitch.tsx`).
struct AccountScreen: View {
  let client: DeviceClient
  var agent: String
  var account: String?
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @State private var form: AccountFormRoute?
  @State private var loggingIn = false
  @State private var removing = false
  @State private var disabling = false
  #if DEBUG
    @State private var demoMcp = false
  #endif

  var body: some View {
    let store = client.store
    let stored = account.flatMap { id in store.settings?.accounts.first { $0.id == id } }
    let gone = account != nil && stored == nil
    let facts = AccountFacts(client: client, agent: agent, account: account, l: l)
    let provider = store.provider(agent)
    let order = AccountRecords.ordered(store.settings, agent: agent).map { $0?.id }
    let logsIn = AccountCapabilities.offersLoginFlow(store.providers, agent: agent)
    // Said only for a directory that is known, which the hint names.
    let hintDir =
      SignInHint.shows(
        providers: store.providers, agent: agent, loginState: facts.loginState, disabled: facts.disabled)
      ? SignInHint.configDir(in: store, agent: agent, account: account) : nil
    Form {
      Section {
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 8) {
            Text(verbatim: facts.name).font(.headline)
            if let plan = facts.plan {
              SoftBadge(plan)
            }
          }
          if let email = facts.email { Footnote(text: email) }
          if let status = facts.status {
            Footnote(text: status, tone: facts.warns ? .primary : .secondary)
          } else {
            Footnote(
              text: l.shared(
                store.accountQuotas.isEmpty ? "settings.accounts.loginChecking" : "settings.accounts.loginUnknown"))
          }
        }
        if let path = stored?.configDir
          ?? store.agentAvailability.first(where: { $0.agent == agent })?.defaultAccountDir
        {
          Text(verbatim: HostPath.display(path, paths: store.hostPaths))
            .font(.footnote.monospaced())
            .environment(\.layoutDirection, .leftToRight)
        }
        if stored == nil {
          Footnote(text: l.shared("settings.accounts.defaultSetup"))
        } else if AgentList.isUnavailable(store.agentAvailability, agent) {
          Footnote(
            text: l.shared(
              "settings.accounts.notUsable", l.isolated(l.providerLabel(agent, store.providers)), l.isolated("PATH")))
        }
        if let hintDir {
          Footnote(text: l.signInHint(agent: agent, displayedDir: HostPath.display(hintDir, paths: store.hostPaths)))
        }
      }
      Section {
        if logsIn {
          Button {
            loggingIn = true
          } label: {
            Label(l.shared("settings.accounts.login"), systemImage: "person.badge.key")
          }
          .disabled(facts.loggingIn)
        }
        Toggle(isOn: Binding(get: { facts.disabled }, set: { setDisabled($0) })) {
          SettingLabel(
            label: l.shared("settings.accounts.disableAccount"),
            description: l.shared(
              facts.disabled
                ? "settings.accounts.disableHiddenDescriptionOnInUse"
                : "settings.accounts.disableHiddenDescriptionOffInUse"))
        }
        .disabled(disabling)
        if let stored, provider?.capabilities.configSharing == true {
          AccountSharingRows(client: client, account: stored)
        }
      }
      if provider?.capabilities.mcpInventory == true {
        Section {
          NavigationLink {
            McpInventoryScreen(client: client, agent: agent, account: account)
          } label: {
            Label(l.shared("settings.accounts.mcp.title"), systemImage: "puzzlepiece.extension")
          }
        }
      }
      Section {
        if let stored {
          Button {
            form = .edit(stored.id)
          } label: {
            Label(l.shared("common.edit"), systemImage: "pencil")
          }
        } else {
          Button {
            form = .renameDefault
          } label: {
            Label(l.shared("settings.accounts.renameDefault"), systemImage: "pencil")
          }
        }
        Button {
          move(order, by: -1)
        } label: {
          Label(l.shared("settings.accounts.moveEarlier"), systemImage: "arrow.up")
        }
        .disabled(AccountRequests.moved(order, account, by: -1) == nil)
        Button {
          move(order, by: 1)
        } label: {
          Label(l.shared("settings.accounts.moveLater"), systemImage: "arrow.down")
        }
        .disabled(AccountRequests.moved(order, account, by: 1) == nil)
      }
      if stored != nil {
        Section {
          Button(role: .destructive) {
            removing = true
          } label: {
            Label(l.shared("common.remove"), systemImage: "trash")
          }
        }
      }
    }
    .navigationTitle(l.shared("settings.accounts.detailsDialogTitle"))
    .navigationBarTitleDisplayModeInline()
    .onChange(of: gone, initial: true) { _, gone in
      if gone { dismiss() }
    }
    #if DEBUG
      .task {
        if DemoAccounts.opens("login") { loggingIn = true }
        if DemoAccounts.opens("mcp") { demoMcp = true }
      }
      .navigationDestination(isPresented: $demoMcp) {
        McpInventoryScreen(client: client, agent: agent, account: account)
      }
    #endif
    .sheet(item: $form) { route in
      AccountFormSheet(client: client, agent: agent, route: route) { form = nil }
    }
    .sheet(isPresented: $loggingIn) {
      AccountLoginSheet(client: client, agent: agent, account: account, start: true) { loggingIn = false }
    }
    .sheet(isPresented: $removing) {
      if let stored {
        RemoveAccountSheet(client: client, account: stored) { removing = false }
      }
    }
  }

  private func setDisabled(_ disable: Bool) {
    disabling = true
    Task {
      _ = await client.performAndWait(
        AccountRequests.setDisabled(agent: agent, account: account, disable),
        failureTitle: l.shared(
          disable ? "settings.accounts.disableFailedTitle" : "settings.accounts.enableFailedTitle"),
        recovery: l.appDataRecovery)
      disabling = false
    }
  }

  private func move(_ order: [String?], by step: Int) {
    guard let next = AccountRequests.moved(order, account, by: step) else { return }
    client.perform(
      AccountRequests.reorderAccounts(agent: agent, next),
      failureTitle: l.shared("settings.accounts.reorderAccountsFailedTitle"), recovery: l.appDataRecovery)
  }
}
