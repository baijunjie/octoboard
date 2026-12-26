import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The agent picker joined to the account picker, with why the chosen account cannot run a session under them, or, for
/// a session the user opens on an account last read as not logged in (`allowSignedOut`), the warning that it opens all
/// the same, and, for a used-up account, that it is used up and when it resets. With `automatic`, the agent picker
/// offers Automatic ahead of the agents, and while it is selected there is no account picker, only what it does. With
/// `accountAutomatic`, the account picker offers an Automatic of its own ahead of the accounts, which while selected
/// stands in the footer for what is said of a chosen account.
struct AgentAccountSection: View {
  let store: DeviceStore
  let context: LaunchContext
  /// Nil where no agent can be picked, which only a form that offers Automatic shows the picker for.
  let choice: LaunchChoice?
  let agentLabel: String
  var automatic: AutomaticAgent? = nil
  var accountAutomatic: AutomaticAccount? = nil
  /// Whether an account last read as not logged in may be chosen (`LaunchChoiceInput.allowSignedOut`).
  var allowSignedOut = false
  /// Whether the pickers are fixed by what holds a conversation.
  var fixed = false
  var headerTitle: String? = nil
  var footerNote: String? = nil
  var onPickAgent: (String) -> Void
  var onPickAccount: (AccountChoice) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let now = context.now
    let isAutomatic = automatic?.isSelected == true
    let isAutomaticAccount = accountAutomatic?.isSelected == true
    Section {
      LabeledPicker(
        selection: Binding<String?>(
          get: { isAutomatic ? nil : (choice?.choice.agent ?? "") },
          set: { agent in
            if let agent { onPickAgent(agent) } else { automatic?.onPick() }
          })
      ) {
        if automatic != nil {
          automaticOption("scheduledTasks.agent.automatic", mark: .agent).tag(String?.none)
        }
        ForEach(choice?.agentOptions ?? []) { option in
          let badge: DialogAgents.Badge? =
            switch option.badge {
            case .notInstalled: .notInstalled
            case .notAdded: .notAdded
            case nil: nil
            }
          AgentBadgeLabel(agent: option.agent, providers: store.providers, badge: badge)
            .option(l).tag(Optional(option.agent))
            .pickerOptionDisabled(option.badge != nil)
        }
      } label: {
        Text(verbatim: agentLabel)
      }
      .disabled(fixed)
      if let choice, !isAutomatic {
        LabeledPicker(
          selection: Binding<String?>(
            get: { isAutomaticAccount ? nil : choice.choice.key },
            set: { key in
              if let key { pick(key) } else { accountAutomatic?.onPick() }
            })
        ) {
          if accountAutomatic != nil {
            automaticOption(
              "scheduledTasks.account.automatic",
              mark: .account(besideUsage: QuotaListing.hasPlanQuota(store.providers, agent: choice.choice.agent)),
              spoken: "scheduledTasks.form.account.automaticDescription"
            ).tag(String?.none)
          }
          ForEach(choice.accountEntries) { entry in
            accountOption(
              l, agent: entry.agent, name: entry.name, quota: entry.quota, exhaustedBy: entry.exhaustedBy,
              note: AccountOptionNote(
                text: l.accountNote(entry, now: now), replacesUsage: entry.disabled || entry.signedOut),
              disabled: isDisabled(entry), keepsMarkRoom: accountAutomatic != nil, providers: store.providers, now: now
            )
            .tag(Optional(entry.key))
          }
        } label: {
          Text(
            verbatim: l.shared(
              "dialog.agentSettings.account", l.isolated(l.providerLabel(choice.choice.agent, store.providers))))
        }
        .disabled(fixed)
      }
    } header: {
      if let headerTitle { SessionChangeHeader(title: headerTitle) }
    } footer: {
      if isAutomatic {
        Text(verbatim: l.shared("scheduledTasks.form.agent.automaticDescription"))
      } else if isAutomaticAccount {
        if accountAutomatic?.explains == true {
          Text(verbatim: l.shared("scheduledTasks.form.account.automaticDescription"))
        }
      } else if let choice {
        let usedUp = choice.accountEntries.first(where: { $0.choice == choice.choice })?.exhaustedBy
        if choice.problem != nil || choice.signInWarning != nil || usedUp != nil || footerNote != nil {
          VStack(alignment: .leading, spacing: 4) {
            if let problem = choice.problem {
              Text(verbatim: l.problem(problem, store: store, now: now)).foregroundStyle(
                SemanticForeground.fieldError.color)
            } else {
              // The picker shows only the chosen account's name: a used-up one says so, and when it resets, under it.
              if let name = choice.signInWarning { SignInWarning(name: name) }
              if let usedUp { Text(verbatim: l.usedUpNote(usedUp, now: now)) }
            }
            if let footerNote { Text(verbatim: footerNote) }
          }
        }
      }
    }
  }

  private func isDisabled(_ entry: ChoiceEntry) -> Bool {
    (accountAutomatic?.isSelected == true || entry.choice != choice?.choice)
      && (entry.changingSharing || (entry.signedOut && !allowSignedOut) || entry.disabled)
  }

  /// The Automatic option, with what `spoken` says of it for VoiceOver alone.
  private func automaticOption(_ nameKey: String, mark: AutomaticMark, spoken: String? = nil) -> some View {
    AutomaticLabel(name: l.shared(nameKey), mark: mark)
      .pickerDetail(name: l.shared(nameKey), detail: nil, spoken: spoken.map { l.shared($0) })
      .pickerMark(width: 16)
  }

  private func pick(_ key: String) {
    if let entry = choice?.accountEntries.first(where: { $0.key == key }) { onPickAccount(entry.choice) }
  }
}

/// The agent picker's Automatic: whether it is what the form is on, and how it is picked.
struct AutomaticAgent {
  var isSelected: Bool
  var onPick: () -> Void
}

/// The account picker's Automatic: whether it is what the form is on, whether the footer then says what it does, and how
/// it is picked.
struct AutomaticAccount {
  var isSelected: Bool
  var explains: Bool
  var onPick: () -> Void
}

/// The mark of Automatic, the desktop window's: a robot for the agent, the accounts' icon for the account.
private enum AutomaticMark: Equatable {
  case agent
  /// `besideUsage` where the accounts under it have usage bars, whose width its mark then takes in the menu.
  case account(besideUsage: Bool)

  var icon: LucideIcon { self == .agent ? .bot : .accounts }
}

/// Automatic as the agent and account pickers show it, its mark laid out as an agent's (`AgentBadgeLabel`).
private struct AutomaticLabel: View {
  let name: String
  let mark: AutomaticMark
  @Environment(\.showsPickerValue) private var isValue

  var body: some View {
    if isValue {
      HStack(spacing: pickerMarkSpacing) {
        Image(lucide: mark.icon)
          .resizable()
          .scaledToFit()
          .frame(width: 16, height: 16)
          .foregroundStyle(Color.primary)
          .accessibilityHidden(true)
        Text(verbatim: name)
      }
    } else {
      Label {
        Text(verbatim: name)
      } icon: {
        // The native menu shows each at its own size.
        switch mark {
        case .agent: Image("AutomaticMenuMark", bundle: .main)
        case .account(besideUsage: false): Image("AutomaticAccountMenuMark", bundle: .main)
        case .account(besideUsage: true): AccountMenuMark(kind: .automatic)
        }
      }
    }
  }
}

/// The warning under the account picker while the chosen account was last read as not logged in, for a session the user
/// opens, which the daemon opens on it all the same (`signedOutWarning` in the desktop window): what the reading was,
/// what opening means and what to do if the agent asks.
private struct SignInWarning: View {
  let name: String
  @Environment(\.localizer) private var l

  var body: some View {
    HStack(alignment: .firstLineCenter, spacing: 4) {
      LucideIcon.triangleAlert.view(size: 16).foregroundStyle(SemanticForeground.warningMark.color)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: l.shared("accountChoice.signedOut.warningTitle", l.isolated(name))).fontWeight(.semibold)
          .firstLineCenterGuide()
        Text(verbatim: l.shared("accountChoice.signedOut.warning"))
        Text(verbatim: l.shared("accountChoice.signedOut.warningRemedy"))
      }
    }
    .accessibilityElement(children: .combine)
  }
}

extension Localizer {
  func accountNote(_ entry: ChoiceEntry, now: Int) -> String? {
    if entry.disabled { return shared("accountChoice.disabled.reason") }
    if entry.signedOut { return shared("accountChoice.signedOut.reason") }
    guard let window = entry.exhaustedBy else { return nil }
    return usedUpNote(window, now: now)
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
  /// What the pickers show when unset: what the session takes from its project or workspace.
  let inherited: ControlOutput.Launch
  /// What the pickers hold: the model and effort now chosen, nil while unset.
  let model: String?
  let effort: String?
  /// The switches the section holds a value of its own for; the others follow.
  let heldSwitches: [String: Bool]
  let followKey: String
  let note: String?
  @Binding var expanded: Bool
  var onModel: (String?) -> Void
  var onEffort: (String?) -> Void
  var onSwitch: (String, Bool?) -> Void
  @Environment(\.localizer) private var l
  @State private var models = AgentModelsLoader()

  var body: some View {
    Section {
      DisclosureGroup(isExpanded: $expanded) {
        LaunchPickers(
          store: store, agent: agent, display: display, inherited: inherited, model: model, effort: effort,
          heldSwitches: heldSwitches, followKey: followKey, switchFollowKey: followKey, models: models,
          onModel: onModel, onEffort: onEffort, onSwitch: onSwitch)
      } label: {
        Text(verbatim: l.shared("dialog.agentSettings.advanced"))
      }
      .groupedRowDisclosure()
    } footer: {
      if expanded, let note { Text(verbatim: note) }
    }
    .loadingModels(models, client: client, agent: agent, account: account, enabled: expanded)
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
        LoadingIndicator()
        Text(verbatim: l.shared("dialog.agentSettings.modelsLoading")).foregroundStyle(.secondary)
      }
    } else if let reason = failure {
      // One row: the reason, and the daemon's text behind Error details under it.
      VStack(alignment: .leading, spacing: 4) {
        Label {
          Text(verbatim: reason)
        } icon: {
          LucideIcon.triangleAlert.view(size: 16).foregroundStyle(SemanticForeground.warningMark.color)
        }
        .labelStyle(.compactInline)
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
      unsetLabel(name(of: inheritedModel)).tag(String?.none)
      ForEach(options) { option in
        optionLabel(option).tag(Optional(option.value)).pickerOptionDisabled(
          option.unavailable && option.value != shown)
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
      unsetLabel(inherited.effort).tag(String?.none)
      ForEach(options) { option in optionLabel(option).tag(Optional(option.value)) }
    } label: {
      Text(verbatim: l.shared("dialog.agentSettings.effort"))
    }
    .disabled(models.isLoading)
    .accessibilityHint(levels.none && !models.isLoading ? l.shared("dialog.agentSettings.noEffort") : "")
  }

  /// The row of an unset picker: that it follows the parent, naming the value it resolves to.
  private func unsetLabel(_ resolved: String?) -> some View {
    let name = l.shared(followKey ?? "dialog.agentSettings.placeholder")
    let detail = resolved.map(l.isolated) ?? (followKey == nil ? nil : l.shared("dialog.agentSettings.inheritOwn"))
    return follow(name, detail)
  }

  private func follow(_ name: String, _ detail: String?) -> some View {
    pickerOption(name: name, detail: detail, value: detail.map { l.app("launch.followWithValue", name, $0) })
  }

  private func optionLabel(_ option: LaunchRules.Option) -> some View {
    let suffix = [
      option.detail, option.unavailable ? l.shared("dialog.agentSettings.modelUnavailable") : nil,
      option.unlisted ? l.shared("dialog.agentSettings.unlisted") : nil,
    ].compactMap { $0 }
    return pickerOption(
      name: option.label, detail: suffix.joined(separator: " · "),
      value: ([option.label] + suffix).joined(separator: " · "))
  }

  private func switchPicker(_ descriptor: ControlOutput.SettingDescriptor) -> some View {
    let stored = store.settings?.providerSettings[agent]?[descriptor.id] ?? nil
    let inheritedValue = inherited.compatibility[descriptor.id] ?? LaunchRules.switchValue(descriptor, stored: stored)
    let state = l.shared(
      inheritedValue ? "dialog.agentSettings.compatibilityOn" : "dialog.agentSettings.compatibilityOff")
    return LabeledPicker(
      selection: Binding(get: { heldSwitches[descriptor.id] }, set: { onSwitch(descriptor.id, $0) }),
      help: compatibilityHelp(descriptor.id)
    ) {
      follow(l.shared(switchFollowKey), state).tag(Bool?.none)
      Text(verbatim: l.shared("dialog.agentSettings.compatibilityOn")).tag(Bool?.some(true))
      Text(verbatim: l.shared("dialog.agentSettings.compatibilityOff")).tag(Bool?.some(false))
    } label: {
      Text(verbatim: switchHeading(agent, descriptor.id))
    }
  }

  private func compatibilityHelp(_ setting: String) -> FieldHelp? {
    let title = ProviderSettings.messageKey(agent: agent, setting: setting, "helpLabel")
    let body = ProviderSettings.messageKey(agent: agent, setting: setting, "description")
    guard let title = ProviderCopy.text(l, title), let message = ProviderCopy.text(l, body) else { return nil }
    return FieldHelp(title: title, message: message)
  }

  private func switchHeading(_ agent: String, _ setting: String) -> String {
    let key = "provider.\(agent).setting.\(setting).heading"
    if l.hasShared(key) { return l.shared(key) }
    let spaced = setting.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
    return spaced.prefix(1).uppercased() + spaced.dropFirst()
  }
}
