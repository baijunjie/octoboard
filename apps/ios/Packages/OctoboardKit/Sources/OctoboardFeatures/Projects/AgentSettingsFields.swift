import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The words naming the fields a form replaced because they changed elsewhere (`docs/product/concurrent-edits.md`):
/// each is named as the dialog labels it, so the user knows which of their edits gave way.
struct EditedFieldLabels {
  let l: Localizer
  let providers: [ControlOutput.ProviderInfo]

  /// The setting's heading, as the launch pickers word it.
  func switchHeading(_ agent: String, _ setting: String) -> String {
    let key = "provider.\(agent).setting.\(setting).heading"
    if l.hasShared(key) { return l.shared(key) }
    let spaced = setting.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
    return spaced.prefix(1).uppercased() + spaced.dropFirst()
  }

  /// The labels of the project dialog's fields at `paths`, each once.
  func project(_ paths: [String]) -> [String] {
    unique(
      paths.map { path in
        let parsed = FieldPath(path)
        let agent = parsed.member.map { l.providerLabel($0, providers) } ?? ""
        switch parsed.field {
        case "name": return l.shared("common.name")
        case "default_agent": return l.shared("dialog.project.defaultAgent")
        case "tags": return l.shared("dialog.project.tags")
        case "description": return l.shared("dialog.project.description")
        case "accounts": return l.shared("dialog.agentSettings.account", l.isolated(agent))
        case "launch":
          switch parsed.key {
          case "effort": return l.shared("dialog.agentSettings.agentEffort", l.isolated(agent))
          case "compatibility": return switchHeading(parsed.member ?? "", parsed.setting ?? "")
          default: return l.shared("dialog.agentSettings.agentModel", l.isolated(agent))
          }
        default: return l.shared("dialog.project.gitWorkflow.title")
        }
      })
  }

  /// The labels of the workspace dialog's fields at `paths`, each once; a launch setting is named as its picker is, the
  /// kind of session first.
  func workspace(_ paths: [String]) -> [String] {
    unique(
      paths.map { path in
        let parsed = FieldPath(path)
        switch parsed.field {
        case "name": return l.shared("common.name")
        case "default_agent", "project_session_agent": return l.shared("dialog.workspace.defaultAgent")
        case "icon": return l.shared("dialog.workspace.avatar")
        case "hub_session_prompt": return l.shared("dialog.workspace.sessionInstructions")
        case "accounts": return l.shared("dialog.workspace.accounts")
        default:
          let kind = l.shared(
            parsed.field == "launch" ? "dialog.workspace.launchHub" : "dialog.workspace.launchProject")
          switch parsed.key {
          case "effort": return "\(kind) \(l.shared("dialog.agentSettings.effort"))"
          case "compatibility": return "\(kind) \(switchHeading(parsed.member ?? "", parsed.setting ?? ""))"
          default: return "\(kind) \(l.shared("dialog.agentSettings.model"))"
          }
        }
      })
  }

  private func unique(_ labels: [String]) -> [String] {
    var seen = Set<String>()
    return labels.filter { seen.insert($0).inserted }
  }
}

/// Tells assistive technology which of the user's edits were replaced because they changed elsewhere.
struct ChangedElsewhereNote: View {
  let labels: [String]
  @Environment(\.localizer) private var l

  var body: some View {
    // Nothing marks it on the screen ("Concurrent edits" in `docs/product/concurrent-edits.md`); assistive technology
    // is told which of the user's edits were replaced and that the current values are shown.
    Color.clear
      .frame(width: 0, height: 0)
      .accessibilityHidden(true)
      .onChange(of: labels) { _, labels in
        guard !labels.isEmpty else { return }
        AccessibilityNotification.Announcement(
          l.shared("dialog.changedElsewhere", ListWording.joined(labels, locale: l.locale), labels.count)
        ).post()
      }
  }
}

/// A dialog's wait for the record a refused write is about, and the paths replaced meanwhile that are worth saying:
/// the refusal's own alert speaks for what it names, and so does the dialog's save while it is out.
struct EditFollowState {
  var pending = PendingConflict()
  var said: [String] = []

  /// Notes `paths` a follow replaced, unless the save is out or a refusal is still waiting; then settles the wait once
  /// the record shows the versions the refusal names.
  mutating func followed(_ paths: [String], busy: Bool, versions: [String: Int]) {
    if !paths.isEmpty, !busy, !pending.isWaiting {
      said += paths.filter { !said.contains($0) }
    }
    pending.observe(current: versions)
  }
}

/// The project's own git workflow settings, in a collapsed group: each item is "Same as global setting" or a value of
/// its own (`GitWorkflowField.tsx`). Squashing, rebase and delivery only matter while sessions work on a branch of
/// their own, so they are hidden on the current branch; their values are kept.
struct GitWorkflowSection: View {
  /// The application-wide settings each item follows by default, as the daemon holds them.
  let global: ControlOutput.GitWorkflowSettings
  @Binding var value: ControlOutput.GitWorkflowOverride
  @Binding var expanded: Bool
  var isDisabled = false
  @Environment(\.localizer) private var l

  var body: some View {
    let onOwnBranch = (value.development ?? global.development) != .inPlace
    Section {
      DisclosureGroup(isExpanded: $expanded) {
        LabeledPicker(selection: $value.development) {
          follow(developmentName(global.development)).tag(ControlOutput.GitDevelopment?.none)
          ForEach(Self.developments, id: \.0) { choice in
            Text(verbatim: l.shared(choice.1)).tag(Optional(choice.0))
          }
        } label: {
          Text(verbatim: l.shared("settings.gitWorkflow.development.label"))
        }
        if onOwnBranch {
          flag("settings.gitWorkflow.squash.label", $value.squashBeforeDelivery, global.squashBeforeDelivery)
          flag(
            "settings.gitWorkflow.rebaseBeforeDelivery.label", $value.rebaseBeforeDelivery, global.rebaseBeforeDelivery)
          LabeledPicker(selection: $value.delivery) {
            follow(deliveryName(global.delivery)).tag(ControlOutput.GitDelivery?.none)
            ForEach(Self.deliveries, id: \.0) { choice in
              Text(verbatim: l.shared(choice.1)).tag(Optional(choice.0))
            }
          } label: {
            Text(verbatim: l.shared("settings.gitWorkflow.delivery.label"))
          }
        }
        flag("settings.gitWorkflow.revertGate.label", $value.revertGate, global.revertGate)
      } label: {
        Text(verbatim: l.shared("dialog.project.gitWorkflow.title"))
      }
      .groupedRowDisclosure()
      .disabled(isDisabled)
    } footer: {
      if expanded { Text(verbatim: l.shared("dialog.project.gitWorkflow.description")) }
    }
  }

  private static let developments: [(ControlOutput.GitDevelopment, String)] = [
    (.inPlace, "settings.gitWorkflow.development.inPlace"), (.branch, "settings.gitWorkflow.development.branch"),
    (.worktree, "settings.gitWorkflow.development.worktree"),
  ]
  private static let deliveries: [(ControlOutput.GitDelivery, String)] = [
    (.ask, "settings.gitWorkflow.delivery.ask"), (.merge, "settings.gitWorkflow.delivery.merge"),
    (.pullRequest, "settings.gitWorkflow.delivery.pullRequest"),
  ]

  private func follow(_ resolved: String?) -> some View {
    let name = l.shared("dialog.project.gitWorkflow.sameAsGlobal")
    return pickerOption(name: name, detail: resolved, value: resolved.map { name + " (" + $0 + ")" })
  }

  private func developmentName(_ value: ControlOutput.GitDevelopment) -> String? {
    Self.developments.first { $0.0 == value }.map { l.shared($0.1) }
  }

  private func deliveryName(_ value: ControlOutput.GitDelivery) -> String? {
    Self.deliveries.first { $0.0 == value }.map { l.shared($0.1) }
  }

  private func flag(_ label: String, _ binding: Binding<Bool?>, _ global: Bool) -> some View {
    LabeledPicker(selection: binding) {
      follow(l.shared(global ? "settings.gitWorkflow.on" : "settings.gitWorkflow.off"))
        .tag(Bool?.none)
      Text(verbatim: l.shared("settings.gitWorkflow.on")).tag(Bool?.some(true))
      Text(verbatim: l.shared("settings.gitWorkflow.off")).tag(Bool?.some(false))
    } label: {
      Text(verbatim: l.shared(label))
    }
  }
}

/// The agent's mark and name, with a status badge for agents that are listed with limited availability.
struct AgentBadgeLabel: View {
  let agent: String
  let providers: [ControlOutput.ProviderInfo]
  var badge: DialogAgents.Badge?
  var inheritance: String?
  var showsMark = true
  @Environment(\.localizer) private var l
  @Environment(\.showsPickerValue) private var isValue

  var body: some View {
    if !showsMark {
      Text(verbatim: title)
    } else if isValue {
      HStack(spacing: pickerMarkSpacing) {
        AgentMark(agent: agent, provider: providers.first { $0.id == agent }, size: 16)
          .foregroundStyle(Color.primary)
          .fixedSize()
        Text(verbatim: title)
      }
    } else if AgentMark.hasMark(agent) {
      Label {
        Text(verbatim: inheritance ?? displayName)
      } icon: {
        Image("AgentMenuMark/\(agent)", bundle: .main)
      }
    } else {
      Text(verbatim: inheritance ?? displayName)
    }
  }

  func option(_ words: Localizer) -> some View {
    let name = words.providerLabel(agent, providers)
    let note = status(words)
    return pickerDetail(name: inheritance ?? name, detail: inheritance == nil ? note : name).pickerMark(width: 16)
  }

  private var displayName: String { l.providerLabel(agent, providers) }

  private func status(_ l: Localizer) -> String? {
    badge.map { l.shared($0 == .notInstalled ? "agents.badge.notInstalled" : "agents.badge.notAdded") }
  }

  private var title: String {
    if let inheritance {
      return "\(inheritance) · \(l.isolated(displayName))"
    }
    guard let status = status(l) else { return displayName }
    return "\(l.isolated(displayName)) · \(status)"
  }
}

/// One agent's account picker in a workspace or project dialog: `inherit` is the project's first entry, "Same as
/// workspace".
struct AccountPickerRow: View {
  let agent: String
  let providers: [ControlOutput.ProviderInfo]
  let offers: [AccountPickers.Offer]
  /// The first entry that inherits, with its words; nil for a workspace, whose account is always one of `offers`.
  let inherit: String?
  @Binding var selection: String
  /// A workspace lists its agents one row each, so the row is named by the agent (with its badge) rather than "account".
  var agentRow = false
  var badge: DialogAgents.Badge?
  @Environment(\.localizer) private var l

  var body: some View {
    LabeledPicker(selection: $selection) {
      if let inherit { Text(verbatim: inherit).tag("") }
      ForEach(offers) { offer in
        pickerOption(
          name: offer.name, detail: offer.off ? l.shared("accountChoice.disabled.reason") : nil
        ).tag(offer.key)
      }
    } label: {
      if agentRow {
        AgentBadgeLabel(agent: agent, providers: providers, badge: badge, showsMark: false)
      } else {
        Text(verbatim: l.shared("dialog.agentSettings.account", l.isolated(l.providerLabel(agent, providers))))
      }
    }
  }
}

struct AgentTabs: View {
  let store: DeviceStore
  let listed: [String]
  let selected: String
  let label: String
  let identifier: String
  let select: (String) -> Void

  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var textSize

  private func badge(_ agent: String) -> DialogAgents.Badge? {
    DialogAgents.badge(added: store.settings?.addedAgents, availability: store.agentAvailability, agent: agent)
  }

  var body: some View {
    let selection = Binding(get: { selected }, set: { select($0) })
    if listed.count <= 3, !textSize.isAccessibilitySize,
      listed.allSatisfy({ badge($0) == nil && l.providerLabel($0, store.providers).count <= 14 })
    {
      Picker(label, selection: selection) {
        ForEach(listed, id: \.self) { agent in
          Text(verbatim: l.providerLabel(agent, store.providers)).tag(agent)
        }
      }
      .pickerStyle(.segmented)
      .systemPickerTint()
      .accessibilityIdentifier(identifier)
    } else {
      LabeledPicker(selection: selection) {
        ForEach(listed, id: \.self) { agent in
          AgentBadgeLabel(agent: agent, providers: store.providers, badge: badge(agent)).option(l).tag(agent)
        }
      } label: {
        Text(verbatim: label)
      }
      .accessibilityIdentifier(identifier)
    }
  }
}
