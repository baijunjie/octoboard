import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What the console dialog reads of the daemon to list the agents it configures: an agent that cannot be picked is
/// listed only while the console still holds a value for it, badged (`docs/product/consoles.md`, "Which agents the
/// agent pickers list").
@MainActor private func configurableAgents(store: DeviceStore, keeps: (String) -> Bool) -> [String] {
  DialogAgents.configurable(
    providers: store.providers, added: store.settings?.addedAgents, availability: store.agentAvailability, keeps: keeps)
}

/// The account each agent's sessions in the console use: one row per agent that can be configured. An agent with no
/// account of its own is a row with just the default account.
struct ConsoleAccountsSection: View {
  let store: DeviceStore
  @Binding var draft: ConsoleDraft
  let read: ConsoleDraft
  @Environment(\.localizer) private var l
  @State private var clock = nowMilliseconds()

  var body: some View {
    let accounts = store.settings?.accounts ?? []
    let agents = configurableAgents(store: store) { stored(draft.accounts[$0], $0) != nil }
    if !agents.isEmpty {
      let groups = store.launchContext(now: clock).groups(defaultName: l.shared("settings.accounts.defaultName"))
      Section {
        ForEach(agents, id: \.self) { agent in
          let entries = groups.first { $0.agent == agent }?.entries ?? []
          let picked = AccountPickers.consoleKey(stored(draft.accounts[agent], agent))
          let offers = AccountPickers.offers(
            entries, key: { AccountPickers.consoleKey($0.account) },
            kept: [picked, AccountPickers.consoleKey(stored(read.accounts[agent], agent))])
          AccountPickerRow(
            agent: agent, providers: store.providers, offers: offers, inherit: nil,
            selection: Binding(
              get: { picked },
              set: { key in
                if let id = AccountPickers.consoleAccount(key: key) {
                  draft.accounts[agent] = id
                } else {
                  draft.accounts.removeValue(forKey: agent)
                }
              }),
            agentRow: true,
            badge: DialogAgents.badge(
              added: store.settings?.addedAgents, availability: store.agentAvailability, agent: agent))
        }
      } header: {
        Text(verbatim: l.shared("dialog.console.accounts"))
      } footer: {
        Text(verbatim: l.shared("dialog.console.accountsNote"))
      }
      .id(accounts.count)
    }
  }

  /// The account `id` names for `agent` among the stored ones; one since removed shows as the default account but stays
  /// as stored until another is picked.
  private func stored(_ id: String?, _ agent: String) -> String? {
    AccountPickers.stored(id, agent: agent, accounts: store.settings?.accounts ?? [])
  }
}

/// The console dialog's collapsed Advanced section: the model, reasoning effort and compatibility switches of the
/// console's console sessions and of its project sessions, for one agent at a time, then the console session
/// instructions (`children`). Until an agent is picked the section follows the console session agent.
struct ConsoleAdvancedSection<Children: View>: View {
  let client: DeviceClient
  let store: DeviceStore
  @Binding var draft: ConsoleDraft
  /// Holds the section's own pickers while the form's request is out; `children` take care of their own fields.
  var isDisabled = false
  @ViewBuilder var children: () -> Children
  @Environment(\.localizer) private var l
  @State private var expanded = false
  @State private var picked: String?
  @State private var models = AgentModelsLoader()

  private func stores(_ agent: String) -> Bool {
    for map in [draft.launch, draft.projectLaunch] {
      let launch = AgentLaunches.launch(map, agent)
      if launch.model != nil || launch.effort != nil || !launch.compatibility.isEmpty { return true }
    }
    return false
  }

  /// The agent shown: the one picked, else the console session agent, else the first listed.
  private func shown(_ listed: [String]) -> String? {
    [picked, draft.defaultAgent].compactMap { $0 }.first(where: listed.contains) ?? listed.first
  }

  var body: some View {
    let listed = configurableAgents(store: store, keeps: stores)
    let agent = shown(listed)
    let account = agent.flatMap {
      AccountPickers.stored(draft.accounts[$0], agent: $0, accounts: store.settings?.accounts ?? [])
    }
    Section {
      DisclosureGroup(isExpanded: $expanded) {
        Group {
          if let agent {
            Picker(selection: Binding(get: { agent }, set: { picked = $0 })) {
              ForEach(listed, id: \.self) { option in
                AgentBadgeLabel(
                  agent: option, providers: store.providers,
                  badge: DialogAgents.badge(
                    added: store.settings?.addedAgents, availability: store.agentAvailability, agent: option)
                ).tag(option)
              }
            } label: {
              Text(verbatim: l.shared("dialog.console.launchAgent"))
            }
            kind("dialog.console.launchConsole", agent: agent, map: \.launch)
            kind("dialog.console.launchProject", agent: agent, map: \.projectLaunch)
          }
        }
        .disabled(isDisabled)
        children()
      } label: {
        Text(verbatim: l.shared("dialog.agentSettings.advanced"))
      }
    } footer: {
      if expanded, agent != nil { Text(verbatim: l.shared("dialog.console.projectLaunchOverridesNote")) }
    }
    .loadingModels(models, client: client, agent: agent ?? "", account: account, enabled: expanded && agent != nil)
  }

  @ViewBuilder
  private func kind(_ title: String, agent: String, map: WritableKeyPath<ConsoleDraft, AgentLaunches.Map>)
    -> some View
  {
    let display = store.provider(agent)?.modelDisplay
    let own = AgentLaunches.launch(draft[keyPath: map], agent)
    Text(verbatim: l.shared(title)).font(.subheadline.weight(.semibold))
    LaunchPickers(
      store: store, agent: agent, display: display, inherited: LaunchRules.none,
      model: LaunchRules.shownModel(display, own.model), effort: own.effort, heldSwitches: own.compatibility,
      followKey: nil, switchFollowKey: "dialog.agentSettings.sameAsAgent", models: models,
      onModel: { AgentLaunches.setModel(&draft[keyPath: map], agent: agent, $0) },
      onEffort: { AgentLaunches.setEffort(&draft[keyPath: map], agent: agent, $0) },
      onSwitch: { AgentLaunches.setSwitch(&draft[keyPath: map], agent: agent, setting: $0, $1) })
  }
}
