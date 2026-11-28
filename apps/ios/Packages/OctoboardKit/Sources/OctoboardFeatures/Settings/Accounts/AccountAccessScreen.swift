import Foundation
import OctoboardClient
import SwiftUI

struct AccountAccessScreen: View {
  let client: DeviceClient
  enum Mode {
    /// Every account of the device, with the control that disables or restores it.
    case manage
    /// The read-only usage opened from a session, starting on its agent (`QuotaListing.listedUsage`).
    case usage(agent: String, session: String)
  }

  var mode: Mode = .manage
  let isCurrent: @MainActor () -> Bool
  @Environment(\.localizer) private var l
  @State private var chosenAgent: String?
  @State private var clock = nowMilliseconds()
  @State private var updating: Set<AccountChoice> = []
  private var agents: [String] {
    AgentList.listed(added: client.store.settings?.addedAgents, providers: client.store.providers)
  }

  var body: some View {
    let store = client.store
    let context = store.launchContext(now: clock)
    let listed = self.listed(context)
    let initial: String? = if case .usage(let agent, _) = mode { agent } else { nil }
    let group = listed.first { $0.agent == (chosenAgent ?? initial) } ?? listed.first
    let form = Form {
      if let group {
        accountSections(group, context: context)
      } else if !agents.isEmpty {
        Section {
          Label(l.shared("rail.quota.noEnabled"), lucide: .gauge).labelStyle(PrimaryIconLabelStyle())
        } footer: {
          Text(verbatim: l.shared("rail.quota.noEnabledHint"))
        }
      } else {
        Section {
          Label(l.shared("rail.quota.none"), lucide: .bot).labelStyle(PrimaryIconLabelStyle())
        } footer: {
          Text(verbatim: l.app("accounts.configureOnHost"))
        }
      }
    }
    .scrollEdgeFade()
    Group {
      if let group, listed.count > 1 {
        let tabs = AgentTabs(
          store: store, listed: listed.map(\.agent), selected: group.agent, label: l.shared("rail.quota.agents"),
          identifier: "account-agents"
        ) { chosenAgent = $0 }
        .padding(.horizontal)
        .padding(.vertical, 8)
        let accounts = form.contentMargins(.top, 0, for: .scrollContent)
        if #available(iOS 26, macOS 26, *) {
          accounts.safeAreaBar(edge: .top, spacing: 0) { tabs }
        } else {
          accounts.safeAreaInset(edge: .top, spacing: 0) { tabs }
        }
      } else {
        form
      }
    }
    .background {
      #if os(iOS)
        Color(uiColor: .systemGroupedBackground).ignoresSafeArea(.container, edges: .top)
      #endif
    }
    .declaresPageBackground(.groupedPage)
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
    .task {
      guard isCurrent(), !Task.isCancelled else { return }
      _ = try? await client.request(.refreshAccountQuotas(.init()))
    }
    .refreshable { await refreshUsage() }
  }

  private func listed(_ context: LaunchContext) -> [QuotaAgentList] {
    switch mode {
    case .manage: return QuotaListing.listed(context)
    case .usage(_, let session):
      // Read from the store, so a turned-off account leaves the list once the session stops running on it.
      return QuotaListing.listedUsage(context, session: client.store.sessions[session])
    }
  }

  private func refreshUsage() async {
    guard isCurrent(), !Task.isCancelled else { return }
    await client.performAndWait(.refreshAccountQuotas(.init()), failureTitle: l.shared("quota.unavailable"))
  }

  private func accountSections(
    _ group: QuotaAgentList, context: LaunchContext
  ) -> some View {
    let store = client.store
    let agent = group.agent
    let sessions = Array(store.sessions.values)
    return ForEach(group.rows) { row in
      let choice = row.choice
      let name = QuotaListing.name(of: row, context: context, fallback: l.shared("settings.accounts.defaultName"))
      Section {
        QuotaAccountRow(
          row: row, reading: QuotaListing.reading(of: row, context: context, sessions: sessions),
          name: name, provider: store.provider(agent), now: clock)
        if case .manage = mode {
          Toggle(
            l.shared("settings.accounts.disableAccount"),
            isOn: Binding(
              get: { row.disabled },
              set: {
                setDisabled($0, choice: choice)
              })
          )
          .accessibilityLabel(l.shared("settings.accounts.disableAccountLabel", l.isolated(name)))
          .disabled(updating.contains(choice))
        }
      }
    }
  }

  private func canOperate(_ choice: AccountChoice) -> Bool {
    isCurrent() && agents.contains(choice.agent)
      && AccountRecords.ordered(client.store.settings, agent: choice.agent).contains { $0?.id == choice.account }
  }

  private func setDisabled(_ disabled: Bool, choice: AccountChoice) {
    guard canOperate(choice), updating.insert(choice).inserted else { return }
    Task {
      defer { updating.remove(choice) }
      guard canOperate(choice) else { return }
      await client.setAccountDisabled(choice, disabled, l: l)
    }
  }
}

extension DeviceClient {
  func setAccountDisabled(_ choice: AccountChoice, _ disabled: Bool, l: Localizer) async {
    await performAndWait(
      AccountRequests.setDisabled(agent: choice.agent, account: choice.account, disabled),
      failureTitle: l.shared(disabled ? "settings.accounts.disableFailedTitle" : "settings.accounts.enableFailedTitle"),
      recovery: l.appDataRecovery)
  }
}
