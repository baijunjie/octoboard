import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The agent picker joined to the account picker, with why the chosen account cannot run a session under them, or, for
/// a session the user opens on an account last read as not logged in (`allowSignedOut`), the warning that it opens all
/// the same, and, for a used-up account, that it is used up and when it resets.
struct AgentAccountSection: View {
  let store: DeviceStore
  let context: LaunchContext
  let choice: LaunchChoice
  let agentLabel: String
  /// Whether an account last read as not logged in may be chosen (`LaunchChoiceInput.allowSignedOut`).
  var allowSignedOut = false
  /// Whether the pickers are fixed by what holds a conversation.
  var fixed = false
  var onPickAgent: (String) -> Void
  var onPickAccount: (AccountChoice) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let now = context.now
    Section {
      LabeledPicker(
        selection: Binding(get: { choice.choice.agent }, set: onPickAgent)
      ) {
        ForEach(choice.agentOptions) { option in
          HStack {
            AgentMark(agent: option.agent, provider: store.provider(option.agent))
            Text(verbatim: l.providerLabel(option.agent, store.providers))
            if let badge = option.badge {
              Text(verbatim: l.shared(badge == .notInstalled ? "agents.badge.notInstalled" : "agents.badge.notAdded"))
                .foregroundStyle(.secondary)
            }
          }
          .tag(option.agent)
          .disabled(option.badge != nil)
        }
      } label: {
        Text(verbatim: agentLabel)
      }
      .disabled(fixed)
      LabeledPicker(
        selection: Binding(
          get: { choice.choice.key }, set: { key in pick(key) })
      ) {
        ForEach(choice.accountEntries) { entry in
          AccountRow(entry: entry, now: now)
            .tag(entry.key)
            .disabled(isDisabled(entry))
        }
      } label: {
        Text(
          verbatim: l.shared(
            "dialog.agentSettings.account", l.isolated(l.providerLabel(choice.choice.agent, store.providers))))
      }
      .disabled(fixed)
    } footer: {
      if let problem = choice.problem {
        Text(verbatim: l.problem(problem, store: store, now: now)).foregroundStyle(.red)
      } else {
        // The picker shows only the chosen account's name: a used-up one says so, and when it resets, under it.
        let usedUp = choice.accountEntries.first(where: { $0.choice == choice.choice })?.exhaustedBy
        if choice.signInWarning != nil || usedUp != nil {
          VStack(alignment: .leading, spacing: 4) {
            if let name = choice.signInWarning { SignInWarning(name: name) }
            if let usedUp { Text(verbatim: l.usedUpNote(usedUp, now: now)) }
          }
        }
      }
    }
  }

  private func isDisabled(_ entry: ChoiceEntry) -> Bool {
    (entry.choice != choice.choice)
      && (entry.changingSharing || (entry.signedOut && !allowSignedOut) || entry.disabled)
  }

  private func pick(_ key: String) {
    if let entry = choice.accountEntries.first(where: { $0.key == key }) { onPickAccount(entry.choice) }
  }
}

/// The warning under the account picker while the chosen account was last read as not logged in, for a session the user
/// opens, which the daemon opens on it all the same (`signedOutWarning` in the desktop window): what the reading was,
/// what opening means and what to do if the agent asks.
private struct SignInWarning: View {
  let name: String
  @Environment(\.localizer) private var l

  var body: some View {
    Label {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: l.shared("accountChoice.signedOut.warningTitle", l.isolated(name))).fontWeight(.semibold)
        Text(verbatim: l.shared("accountChoice.signedOut.warning"))
        Text(verbatim: l.shared("accountChoice.signedOut.warningRemedy"))
      }
    } icon: {
      Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
    }
    .accessibilityElement(children: .combine)
  }
}

/// An account in the picker: its name with a short note under it, saying why it cannot be chosen or that it is used up
/// and when it resets, and a compact usage bar of what remains of its quota.
private struct AccountRow: View {
  let entry: ChoiceEntry
  let now: Int
  @Environment(\.localizer) private var l
  @Environment(\.showsPickerValue) private var isValue

  var body: some View {
    let note = note
    VStack(alignment: .leading) {
      Text(verbatim: entry.name)
      // Beside a picker's label only the name is shown, as a `Form`'s picker shows it.
      if let note, !isValue { Text(verbatim: note).font(.caption).foregroundStyle(.secondary) }
    }
  }

  /// A turned-off or not-logged-in account says so in place of its usage; a used-up one says when it resets.
  private var note: String? {
    if entry.disabled { return l.shared("accountChoice.disabled.reason") }
    if entry.signedOut { return l.shared("accountChoice.signedOut.reason") }
    guard let window = entry.exhaustedBy else { return nil }
    return l.usedUpNote(window, now: now)
  }
}

/// The chosen account's remaining quota as a compact bar, grey once it is used up.
struct UsageBar: View {
  let share: Double
  var usedUp = false

  var body: some View {
    Capsule()
      .fill(.quaternary)
      .overlay(alignment: .leading) {
        GeometryReader { proxy in
          Capsule().fill(usedUp ? Color.gray : Color.accentColor).frame(width: proxy.size.width * share)
        }
      }
      .frame(height: 4)
      .accessibilityHidden(true)
  }
}

/// The collapsed Advanced section: the model, reasoning effort and compatibility switches of the chosen agent and
/// account, showing what a session would inherit. The models are asked of the daemon only once it is opened.
struct AdvancedLaunchSection: View {
  let client: DeviceClient
  let store: DeviceStore
  let agent: String
  let account: String?
  let display: ControlOutput.ModelDisplay?
  /// What the pickers show when unset: what the session takes from its project or console.
  let inherited: ControlOutput.Launch
  /// What the pickers hold: the model and effort now chosen, nil while unset.
  let model: String?
  let effort: String?
  /// The switches the section holds a value of its own for; the others follow.
  let heldSwitches: [String: Bool]
  let followKey: String
  let note: String?
  @Binding var expanded: Bool
  /// The models the owner loads (`loadingModels`), where it needs them itself; else the section asks for them once it
  /// is opened.
  var models: AgentModelsLoader? = nil
  var onModel: (String?) -> Void
  var onEffort: (String?) -> Void
  var onSwitch: (String, Bool?) -> Void
  @Environment(\.localizer) private var l
  @State private var ownModels = AgentModelsLoader()

  var body: some View {
    Section {
      DisclosureGroup(isExpanded: $expanded) {
        LaunchPickers(
          store: store, agent: agent, display: display, inherited: inherited, model: model, effort: effort,
          heldSwitches: heldSwitches, followKey: followKey, switchFollowKey: followKey, models: models ?? ownModels,
          onModel: onModel, onEffort: onEffort, onSwitch: onSwitch)
      } label: {
        Text(verbatim: l.shared("dialog.agentSettings.advanced"))
      }
      .groupedRowDisclosure()
    } footer: {
      if expanded, let note { Text(verbatim: note) }
    }
    .loadingModels(ownModels, client: client, agent: agent, account: account, enabled: expanded && models == nil)
  }
}

extension View {
  /// Asks the daemon for the models of `agent` under `account` while `enabled`, and again when either changes.
  func loadingModels(_ models: AgentModelsLoader, client: DeviceClient, agent: String, account: String?, enabled: Bool)
    -> some View
  {
    task(id: ModelsQuery(agent: agent, account: account, enabled: enabled)) {
      guard enabled else { return }
      await models.load(client: client, agent: agent, account: account)
    }
  }
}

private struct ModelsQuery: Equatable {
  var agent: String
  var account: String?
  var enabled: Bool
}

/// The model and reasoning effort pickers and the compatibility switches of one agent, showing what a launch would
/// inherit while a value is unset. `followKey` words an unset model or effort that follows a parent (nil where none
/// does: the agent's own setting), `switchFollowKey` an unset switch. The models are `models`', which the owner loads
/// (`loadingModels`).
struct LaunchPickers: View {
  let store: DeviceStore
  let agent: String
  let display: ControlOutput.ModelDisplay?
  let inherited: ControlOutput.Launch
  let model: String?
  let effort: String?
  let heldSwitches: [String: Bool]
  let followKey: String?
  let switchFollowKey: String
  let models: AgentModelsLoader
  var onModel: (String?) -> Void
  var onEffort: (String?) -> Void
  var onSwitch: (String, Bool?) -> Void
  @Environment(\.localizer) private var l

  var body: some View { content }

  @ViewBuilder private var content: some View {
    if models.isLoading {
      HStack {
        ProgressView()
        Text(verbatim: l.shared("dialog.agentSettings.modelsLoading")).foregroundStyle(.secondary)
      }
    } else if let reason = failure {
      // One row: the reason, and the daemon's text behind Error details under it.
      VStack(alignment: .leading, spacing: 4) {
        Label {
          Text(verbatim: reason)
        } icon: {
          Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
        .font(.callout)
        FailureDetails(failureDetail)
      }
    }
    modelPicker
    effortPicker
    ForEach(LaunchRules.compatibilitySettings(store.providers, agent), id: \.id) { descriptor in
      switchPicker(descriptor)
    }
  }

  /// The daemon's English text the reason leaves out, shown under it as the desktop's failure body keeps it behind
  /// Details.
  private var failureDetail: String? {
    switch models.state {
    case .failed(let error): l.failureDetail(error)
    case .ready(let answer):
      answer.unavailable.flatMap {
        l.unwordedText(DaemonError(code: $0.code, params: $0.params, message: $0.message))
      }
    default: nil
    }
  }

  /// Why the daemon has no list of models, in words.
  private var failure: String? {
    switch models.state {
    case .failed(let error): l.failureSentence(error)
    case .ready(let answer):
      answer.unavailable.map {
        l.sentence(DaemonError(code: $0.code, params: $0.params, message: $0.message))
      }
    default: nil
    }
  }

  private func name(of id: String?) -> String? {
    guard let id else { return nil }
    let listed = models.answer?.models.first { $0.id == id }
    return listed?.version ?? listed?.name ?? id
  }

  private var inheritedModel: String? {
    LaunchRules.shownModel(display, inherited.model) ?? models.answer?.defaultModel
  }

  private var modelPicker: some View {
    let shown = LaunchRules.shownModel(display, model)
    let known = (models.answer?.models ?? []).map(LaunchRules.modelOption)
    let options = LaunchRules.options(known, current: shown, listed: models.isListed)
    return LabeledPicker(
      selection: Binding(get: { shown }, set: onModel)
    ) {
      Text(verbatim: unsetLabel(name(of: inheritedModel))).tag(String?.none)
      ForEach(options) { option in
        optionLabel(option).tag(Optional(option.value)).disabled(option.unavailable && option.value != shown)
      }
    } label: {
      Text(verbatim: l.shared("dialog.agentSettings.model"))
    }
    .disabled(models.isLoading)
  }

  private var effortPicker: some View {
    let chosen = LaunchRules.shownModel(display, model) ?? models.answer?.defaultModel
    let levels = LaunchRules.effortLevels(models.answer?.models ?? [], model: chosen)
    let options = LaunchRules.options(
      levels.levels.map { LaunchRules.Option(value: $0, label: $0) }, current: effort, listed: models.isListed)
    return LabeledPicker(
      selection: Binding(get: { effort }, set: onEffort)
    ) {
      Text(verbatim: unsetLabel(inherited.effort)).tag(String?.none)
      ForEach(options) { option in optionLabel(option).tag(Optional(option.value)) }
    } label: {
      Text(verbatim: l.shared("dialog.agentSettings.effort"))
    }
    .disabled(models.isLoading)
    .accessibilityHint(levels.none && !models.isLoading ? l.shared("dialog.agentSettings.noEffort") : "")
  }

  /// The row of an unset picker: that it follows the parent, naming the value it resolves to.
  private func unsetLabel(_ resolved: String?) -> String {
    guard let followKey else {
      let placeholder = l.shared("dialog.agentSettings.placeholder")
      return resolved.map { l.app("launch.followWithValue", placeholder, l.isolated($0)) } ?? placeholder
    }
    return l.app(
      "launch.followWithValue", l.shared(followKey),
      resolved.map(l.isolated) ?? l.shared("dialog.agentSettings.inheritOwn"))
  }

  private func optionLabel(_ option: LaunchRules.Option) -> some View {
    let suffix = [
      option.detail, option.unavailable ? l.shared("dialog.agentSettings.modelUnavailable") : nil,
      option.unlisted ? l.shared("dialog.agentSettings.unlisted") : nil,
    ].compactMap { $0 }
    return Text(verbatim: ([option.label] + suffix).joined(separator: " · "))
  }

  private func switchPicker(_ descriptor: ControlOutput.SettingDescriptor) -> some View {
    let stored = store.settings?.providerSettings[agent]?[descriptor.id] ?? nil
    let inheritedValue = inherited.compatibility[descriptor.id] ?? LaunchRules.switchValue(descriptor, stored: stored)
    let state = l.shared(
      inheritedValue ? "dialog.agentSettings.compatibilityOn" : "dialog.agentSettings.compatibilityOff")
    return LabeledPicker(
      selection: Binding(get: { heldSwitches[descriptor.id] }, set: { onSwitch(descriptor.id, $0) })
    ) {
      Text(verbatim: l.app("launch.followWithValue", l.shared(switchFollowKey), state)).tag(Bool?.none)
      Text(verbatim: l.shared("dialog.agentSettings.compatibilityOn")).tag(Bool?.some(true))
      Text(verbatim: l.shared("dialog.agentSettings.compatibilityOff")).tag(Bool?.some(false))
    } label: {
      Text(verbatim: switchHeading(agent, descriptor.id))
    }
  }

  private func switchHeading(_ agent: String, _ setting: String) -> String {
    let key = "provider.\(agent).setting.\(setting).heading"
    if l.hasShared(key) { return l.shared(key) }
    let spaced = setting.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
    return spaced.prefix(1).uppercased() + spaced.dropFirst()
  }
}
