import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The account usage panel (`docs/product/account-quota-panel.md`) as a sheet: one tab per agent that is added and
/// installed, listing its accounts with their quota. It opens on the tab of the selected session's agent, scrolled to
/// that session's account, and offers nothing to edit: its own buttons lead to Settings.
struct QuotaPanelScreen: View {
  let client: DeviceClient
  let session: String?
  @State private var chosen: String?
  @State private var clock = nowMilliseconds()
  @State private var redeeming: RedeemTarget?
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets

  init(client: DeviceClient, session: String?) {
    self.client = client
    self.session = session
    _chosen = State(initialValue: client.store.sessions[session ?? ""]?.agent)
  }

  var body: some View {
    let store = client.store
    let context = store.launchContext(now: clock)
    let selected = session.flatMap { store.sessions[$0] }
    let inUse = QuotaListing.inUse(selected)
    let listed = QuotaListing.listed(context, inUse: inUse)
    let shown = listed.first { $0.agent == chosen } ?? listed.first
    NavigationStack {
      Group {
        if let shown {
          VStack(spacing: 0) {
            Picker(l.shared("rail.quota.agents"), selection: Binding(get: { shown.agent }, set: { chosen = $0 })) {
              ForEach(listed) { list in
                Text(verbatim: l.providerLabel(list.agent, store.providers)).tag(list.agent)
              }
            }
            .pickerStyle(.segmented)
            .padding([.horizontal, .top])
            .padding(.bottom, 8)
            accounts(
              shown, context: context, store: store, current: selected.flatMap { $0.agent == shown.agent ? $0 : nil })
          }
        } else {
          empty(QuotaListing.emptyState(context))
        }
      }
      .safeAreaInset(edge: .bottom) {
        // Manage accounts is left out where the empty state's own button already leads there.
        if shown != nil || [.noAgentAvailable, .noReporting].contains(QuotaListing.emptyState(context)) {
          Button {
            manage()
          } label: {
            Label(l.shared("rail.quota.manage"), systemImage: "key")
              .frame(maxWidth: .infinity)
          }
          .buttonStyle(.bordered)
          .padding()
          .background(.bar)
        }
      }
      .navigationTitle(l.shared("rail.quota"))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button {
            sheets?.dismiss()
          } label: {
            Text(verbatim: l.shared("common.close"))
          }
        }
      }
      .navigationDestination(item: $redeeming) { target in
        ResetCreditScreen(client: client, target: target)
      }
    }
    .onReceive(Timer.publish(every: 30, on: .main, in: .common).autoconnect()) { _ in clock = nowMilliseconds() }
    // The panel asks for fresh readings as it opens; each one that finishes follows as an update.
    .task { _ = try? await client.request(.refreshAccountQuotas(.init())) }
  }

  private func accounts(
    _ list: QuotaAgentList, context: LaunchContext, store: DeviceStore, current: ControlOutput.Session?
  ) -> some View {
    ScrollViewReader { proxy in
      List {
        ForEach(list.rows) { row in
          let name = QuotaListing.name(of: row, context: context, fallback: l.shared("settings.accounts.defaultName"))
          QuotaAccountRow(
            row: row, reading: QuotaListing.reading(of: row, context: context, sessions: Array(store.sessions.values)),
            name: name, provider: store.provider(row.agent), now: clock
          ) {
            redeeming = RedeemTarget(agent: row.agent, account: row.account?.id, name: name)
          }
          .id(row.id)
        }
      }
      .listStyle(.plain)
      .refreshable {
        await client.performAndWait(.refreshAccountQuotas(.init()), failureTitle: l.shared("quota.unavailable"))
      }
      .task(id: list.agent) {
        // The selected session's account is the one the user came to read.
        guard let current else { return }
        let key = AccountChoice(agent: current.agent, account: current.accountId).key
        if list.rows.contains(where: { $0.id == key }) { proxy.scrollTo(key, anchor: .top) }
      }
    }
  }

  @ViewBuilder
  private func empty(_ state: QuotaEmptyState) -> some View {
    switch state {
    case .addAgent:
      ContentUnavailableView {
        Label(l.shared("rail.quota.none"), systemImage: "cpu")
      } description: {
        Text(verbatim: l.shared("rail.quota.noneHint"))
      } actions: {
        Button(l.shared("agents.addAction")) { manage(addAgent: true) }
          .buttonStyle(.borderedProminent)
      }
    case .noEnabledAccount:
      ContentUnavailableView {
        Label(l.shared("rail.quota.noEnabled"), systemImage: "gauge.with.dots.needle.50percent")
      } description: {
        Text(verbatim: l.shared("rail.quota.noEnabledHint"))
      } actions: {
        Button(l.shared("rail.quota.manage")) { manage() }
          .buttonStyle(.borderedProminent)
      }
    case .noReporting:
      ContentUnavailableView {
        Label(l.shared("rail.quota.noReporting"), systemImage: "gauge.with.dots.needle.50percent")
      } description: {
        Text(verbatim: l.shared("rail.quota.noReportingHint"))
      }
    case .noAgentAvailable:
      ContentUnavailableView {
        Label(l.shared("rail.quota.noneInstalled"), systemImage: "gauge.with.dots.needle.50percent")
      } description: {
        Text(verbatim: l.shared("rail.quota.noneInstalledHint", l.isolated("PATH")))
      }
    }
  }

  /// Settings at its Agent accounts section, which replaces this sheet.
  private func manage(addAgent: Bool = false) {
    sheets?.present(SettingsDialogs.settings(client: client, section: .accounts, addAgent: addAgent))
  }
}

/// The account a reset is to be redeemed on, under the name the panel shows it by.
struct RedeemTarget: Hashable {
  var agent: String
  var account: String?
  var name: String
}
