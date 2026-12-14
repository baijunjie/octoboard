import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The agents and their accounts (`docs/product/settings.md`, "Agent accounts"; `docs/product/agent-accounts.md`): the
/// three switches, then the agents the user added in their order, each opening its own screen with its accounts, tags,
/// settings and CLI version. Opening the section asks the daemon to refresh the quotas that are due and to check the
/// versions of the agents' CLIs, and takes up a login found running.
struct AccountsSettings: View {
  let client: DeviceClient
  /// Puts the Add agent dialog in front, as the error alert's and the empty session area's Add agent button ask.
  var addAgent = false
  /// The steer that opened this page as it asked for Add agent, whose hold on Settings' alert (`SettingsAlertHolds`)
  /// this page releases once Add agent closes.
  var steerHold: UUID?
  @Environment(\.localizer) private var l
  @State private var sheet: AccountsRoute?
  @State private var opened = false
  @Environment(\.settingsAlertHolds) private var alertHolds
  /// This page's own hold on Settings' alert while a sheet is open here.
  @State private var holdID = UUID()
  #if DEBUG
    @State private var demoAgent = false
  #endif

  /// The dialogs of the section that are shown over it.
  private enum AccountsRoute: Identifiable {
    case addAgent
    case login(agent: String, account: String?)

    var id: String {
      switch self {
      case .addAgent: "add-agent"
      case .login(let agent, let account): "login:\(agent)/\(account ?? "")"
      }
    }
  }

  var body: some View {
    let store = client.store
    let agents = AgentList.listed(added: store.settings?.addedAgents, providers: store.providers)
    Section {
      // The first row is always there, which the lazy rows below it are not: what it carries starts with the section.
      DaemonSwitchRow(client: client, field: .autoSelectAccount)
        .task { await open() }
        #if DEBUG
          .navigationDestination(isPresented: $demoAgent) { AgentScreen(client: client, agent: "claude") }
        #endif
        // A failure handed up to Settings waits while a sheet is open here, which its alert would collide with: this
        // page's own hold, and, once the Add agent a steer asked for closes, the steer's.
        .onChange(of: sheet != nil) { _, open in
          if open {
            alertHolds?.take(holdID)
          } else {
            releaseHolds()
          }
        }
        .onDisappear { releaseHolds() }
        .sheet(item: $sheet) { route in
          switch route {
          case .addAgent:
            AddAgentSheet(client: client) { sheet = nil }
          case .login(let agent, let account):
            AccountLoginSheet(client: client, agent: agent, account: account, start: false) { sheet = nil }
          }
        }
      DaemonSwitchRow(client: client, field: .autoSwitchOnUsageLimit)
      DaemonSwitchRow(client: client, field: .autoStartQuotaWindows)
    } header: {
      Text(verbatim: l.shared("settings.accounts.description", l.isolated("PATH"))).textCase(nil)
    }
    Section {
      if agents.isEmpty {
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: l.shared("settings.accounts.noAgents")).font(.headline)
          Footnote(text: l.shared("settings.accounts.noAgentsHint"))
        }
      }
      ForEach(agents, id: \.self) { agent in
        AgentRow(client: client, agent: agent)
      }
      Button {
        sheet = .addAgent
      } label: {
        Label(l.shared("settings.accounts.addAgent"), systemImage: "plus")
      }
    } header: {
      Text(verbatim: l.shared("settings.accounts.agents"))
    }
    .id("accounts.agents")
  }

  private func releaseHolds() {
    alertHolds?.release(holdID)
    if let steerHold { alertHolds?.release(steerHold) }
  }

  /// What opening the section does: the Add agent dialog when asked, a login found running taken up where it can be
  /// followed or cancelled, and a refresh of what is due. The statuses held are shown whether or not these succeed.
  private func open() async {
    if !opened {
      opened = true
      if addAgent {
        sheet = .addAgent
      } else if let running = client.store.accountLogins.values.first(where: { AccountRecords.isActive($0) }) {
        sheet = .login(agent: running.agent, account: running.account)
      }
    }
    #if DEBUG
      if DemoAccounts.opens("agent") { demoAgent = true }
    #endif
    _ = try? await client.request(AccountRequests.refreshQuotas())
    _ = try? await client.request(AccountRequests.checkCLIs())
  }
}

/// An added agent: its mark and name, and whether it is missing or has an update waiting.
private struct AgentRow: View {
  let client: DeviceClient
  var agent: String
  @Environment(\.localizer) private var l

  var body: some View {
    let store = client.store
    let provider = store.provider(agent)
    let status = store.agentCliStatuses[agent]
    let missing = AgentList.isUnavailable(store.agentAvailability, agent)
    NavigationLink {
      AgentScreen(client: client, agent: agent)
    } label: {
      HStack(spacing: 12) {
        AgentMark(agent: agent, provider: provider, size: 22)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: l.providerLabel(agent, store.providers))
          if missing {
            Footnote(text: l.shared("agents.badge.notInstalled"))
          } else if let installed = status?.installedVersion {
            Footnote(
              text: CliVersion.hasUpdate(status)
                ? l.shared("settings.accounts.versionItemUpdate", l.isolated(installed)) : installed)
          }
        }
      }
    }
  }
}
