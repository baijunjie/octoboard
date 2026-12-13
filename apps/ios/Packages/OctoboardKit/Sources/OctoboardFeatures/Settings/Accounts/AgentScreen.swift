import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// One added agent: its accounts in the user's order (with Add account where its provider can have accounts beyond the
/// default, `capabilities.owned_accounts`), its tags and declared settings, which apply to every account of
/// it, and the version of its CLI. The menu moves it along the list of agents and removes it from the list
/// (`AgentMenus.tsx`, `AgentSettingsDialog.tsx`, `AgentVersionDialog.tsx`).
struct AgentScreen: View {
  let client: DeviceClient
  var agent: String
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @State private var form: AccountFormRoute?
  @State private var loggingIn: LoginTarget?
  @State private var removing = false
  #if DEBUG
    @State private var demoAccount = false
  #endif

  private struct LoginTarget: Identifiable {
    var account: String?
    var id: String { account ?? "" }
  }

  var body: some View {
    let store = client.store
    let added = store.settings?.addedAgents
    let listed = added?.contains(agent) ?? true
    let missing = AgentList.isUnavailable(store.agentAvailability, agent)
    Form {
      Section {
        ForEach(AccountRecords.ordered(store.settings, agent: agent).map { $0?.id }, id: \.self) { account in
          AgentAccountRow(client: client, agent: agent, account: account) {
            loggingIn = LoginTarget(account: account)
          }
        }
        if AccountCapabilities.offersOwnedAccounts(store.providers, agent: agent) {
          Button {
            form = .create
          } label: {
            Label(l.shared("settings.accounts.add"), systemImage: "plus")
          }
        }
      } header: {
        Text(verbatim: l.shared("settings.accounts.table.label", l.isolated(l.providerLabel(agent, store.providers))))
      } footer: {
        if missing {
          Text(
            verbatim: l.shared(
              "settings.accounts.notInstalledTip", l.isolated(l.providerLabel(agent, store.providers)),
              l.isolated("PATH")))
        }
      }
      AgentTagsSection(client: client, agent: agent)
      ProviderSettingsSection(client: client, agent: agent)
      if !missing {
        CliVersionSection(client: client, agent: agent)
      }
    }
    .navigationTitle(l.providerLabel(agent, store.providers))
    .navigationBarTitleDisplayModeInline()
    .toolbar {
      if let added {
        ToolbarItem(placement: .primaryAction) {
          menu(added)
        }
      }
    }
    .onChange(of: listed) { _, listed in
      if !listed { dismiss() }
    }
    #if DEBUG
      .task { if DemoAccounts.opens("account") { demoAccount = true } }
      .navigationDestination(isPresented: $demoAccount) { AccountScreen(client: client, agent: agent, account: "p1") }
    #endif
    .sheet(item: $form) { route in
      AccountFormSheet(client: client, agent: agent, route: route) { form = nil }
    }
    .sheet(item: $loggingIn) { target in
      AccountLoginSheet(client: client, agent: agent, account: target.account, start: true) { loggingIn = nil }
    }
    .sheet(isPresented: $removing) {
      RemoveAgentSheet(client: client, agent: agent) { removing = false }
    }
  }

  private func menu(_ added: [String]) -> some View {
    Menu {
      Button {
        move(added, by: -1)
      } label: {
        Label(l.shared("settings.accounts.moveEarlier"), systemImage: "arrow.up")
      }
      .disabled(AgentList.moved(added, agent, by: -1) == nil)
      Button {
        move(added, by: 1)
      } label: {
        Label(l.shared("settings.accounts.moveLater"), systemImage: "arrow.down")
      }
      .disabled(AgentList.moved(added, agent, by: 1) == nil)
      Divider()
      Button(role: .destructive) {
        removing = true
      } label: {
        Label(l.shared("settings.accounts.removeAgent"), systemImage: "trash")
      }
    } label: {
      Image(systemName: "ellipsis.circle")
    }
    .accessibilityLabel(
      l.shared("settings.accounts.agentActions", l.isolated(l.providerLabel(agent, client.store.providers))))
  }

  private func move(_ added: [String], by step: Int) {
    guard let next = AgentList.moved(added, agent, by: step) else { return }
    client.perform(
      AccountRequests.reorderAgents(next), failureTitle: l.shared("settings.accounts.reorderAgentsFailedTitle"),
      recovery: l.appDataRecovery)
  }
}

/// Confirms taking an agent off the added list. It says the agent's accounts are kept and, when consoles, projects or
/// sessions still use the agent, names them and says they keep their setting.
struct RemoveAgentSheet: View {
  let client: DeviceClient
  var agent: String
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var busy = false

  var body: some View {
    let store = client.store
    let name = l.providerLabel(agent, store.providers)
    let usage = AgentList.usage(of: agent, in: store)
    AccountsSheet(
      title: l.shared("settings.accounts.removeAgent"), confirmLabel: l.shared("common.remove"), destructive: true,
      confirmDisabled: busy, dismissLabel: l.shared("common.cancel"), onDismiss: onClose, onConfirm: remove
    ) {
      Section {
        Text(verbatim: l.shared("settings.accounts.removeAgentMessage", l.isolated(name)))
        if !usage.isEmpty {
          Text(verbatim: l.shared("settings.accounts.removeAgentInUse", l.isolated(name)))
          if !usage.consoles.isEmpty {
            use(usage.consoles, l.shared("settings.accounts.removeAgentConsolesDefault", usage.consoles.count))
          }
          if !usage.projects.isEmpty {
            use(usage.projects, l.shared("settings.accounts.removeAgentProjectsDefault", usage.projects.count))
          }
          if !usage.sessions.isEmpty {
            use(usage.sessions, l.shared("settings.accounts.removeAgentSessionsUsing", usage.sessions.count))
          }
        }
      }
    }
  }

  /// Names are listed while they are few enough to read in a line, else only counted.
  @ViewBuilder
  private func use(_ names: [String], _ count: String) -> some View {
    if names.count <= 5 {
      Text(
        verbatim: l.shared(
          "settings.accounts.removeAgentNamed", count, l.isolatedList(names)))
    } else {
      Text(verbatim: count)
    }
  }

  private func remove() {
    busy = true
    Task {
      let done = await client.performAndWait(
        AccountRequests.removeAgent(agent), failureTitle: l.shared("settings.accounts.removeAgentFailedTitle"),
        keepTitle: true, recovery: l.appDataRecovery)
      busy = false
      if done { onClose() }
    }
  }
}
