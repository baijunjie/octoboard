import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// An agent's tags, which tell a session choosing an agent what it is good for and apply to every account of the agent
/// (`AgentTagsSetting.tsx`). Each change is a checked write of the agent's own path, so another client's change to the
/// same tags is refused as a conflict and shows instead; the list asked for shows until the store has caught up.
struct AgentTagsSection: View {
  let client: DeviceClient
  var agent: String
  @Environment(\.localizer) private var l
  @State private var asked: [String]?

  var body: some View {
    let stored = client.store.settings?.agentTags[agent] ?? []
    TagsField(
      title: l.shared("settings.accounts.tags.heading"), addPrompt: l.shared("settings.accounts.tags.add"),
      emptyPrompt: l.shared("settings.accounts.tags.none"),
      tags: Binding(get: { asked ?? stored }, set: { change($0) })
    )
    .onChange(of: stored) { _, _ in asked = nil }
  }

  private func change(_ tags: [String]) {
    let path = AccountRequests.tagsPath(agent)
    guard let base = client.settingsWrites.begin([path], versions: client.store.settings?.versions ?? [:]) else {
      return
    }
    asked = tags
    var request = AccountRequests.tags(agent: agent, tags)
    request.baseVersions = base.isEmpty ? nil : base
    Task {
      let ok = await client.performAndWait(
        .updateSettings(request), failureTitle: l.shared("settings.accounts.tags.saveFailedTitle"))
      if !ok { client.settingsWrites.failed([path]) }
      asked = nil
    }
  }
}

/// The settings the agent's provider declares, each applying to every account of the agent: a switch, or a choice among
/// those the provider offers with "follow each account's own configuration" besides them (`AgentProviderSettings.tsx`).
/// The app lists what the daemon declares; the wording is the provider's own where the shared table has it, else the
/// setting's id read as words. A choice that declares it must be confirmed is asked about before it is saved. The
/// provider's general note about its sessions (`provider.<id>.sessionNote`), which holds whatever its settings are set
/// to, follows as secondary text where the provider has one.
struct ProviderSettingsSection: View {
  let client: DeviceClient
  var agent: String
  @Environment(\.localizer) private var l

  var body: some View {
    let settings = client.store.provider(agent)?.settings ?? []
    ForEach(settings, id: \.id) { descriptor in
      switch descriptor.kind {
      case .switch: SwitchSettingRow(client: client, agent: agent, descriptor: descriptor)
      case .choice(let choice):
        ChoiceSettingRow(client: client, agent: agent, descriptor: descriptor, choices: choice.choices)
      default: EmptyView()
      }
    }
    if let note = ProviderCopy.text(l, "provider.\(agent).sessionNote") {
      Section {
        Footnote(text: note)
      }
    }
  }
}

private struct SwitchSettingRow: View {
  let client: DeviceClient
  var agent: String
  var descriptor: ControlOutput.SettingDescriptor
  @Environment(\.localizer) private var l
  @State private var busy = false

  var body: some View {
    let stored = ProviderSettings.stored(client.store.settings, agent: agent, setting: descriptor.id)
    let heading =
      ProviderCopy.setting(l, agent: agent, setting: descriptor.id, "heading") ?? ProviderSettings.words(descriptor.id)
    Section {
      Toggle(isOn: Binding(get: { ProviderSettings.switchValue(descriptor, stored: stored) }, set: { change($0) })) {
        SettingLabel(
          label: heading, description: ProviderCopy.setting(l, agent: agent, setting: descriptor.id, "description"))
      }
      .disabled(busy)
    }
  }

  private func change(_ value: Bool) {
    busy = true
    Task {
      _ = await client.performAndWait(
        AccountRequests.setProviderSetting(agent: agent, setting: descriptor.id, .bool(value)),
        failureTitle: ProviderCopy.setting(l, agent: agent, setting: descriptor.id, "saveFailedTitle")
          ?? l.shared("settings.accounts.setting.saveFailedTitle"))
      busy = false
    }
  }
}

private struct ChoiceSettingRow: View {
  let client: DeviceClient
  var agent: String
  var descriptor: ControlOutput.SettingDescriptor
  var choices: [ControlOutput.SettingChoice]
  @Environment(\.localizer) private var l
  @State private var busy = false
  @State private var confirming: String?

  private static let inherit = "\u{0}inherit"

  private func copy(_ name: String) -> String? {
    ProviderCopy.setting(l, agent: agent, setting: descriptor.id, name)
  }

  private func label(_ value: String) -> String { copy("choice.\(value)") ?? ProviderSettings.words(value) }

  var body: some View {
    let stored = ProviderSettings.choiceValue(
      ProviderSettings.stored(client.store.settings, agent: agent, setting: descriptor.id))
    let heading = copy("heading") ?? ProviderSettings.words(descriptor.id)
    Section {
      Picker(selection: Binding(get: { stored ?? Self.inherit }, set: { choose($0) })) {
        Text(verbatim: copy("inherit") ?? l.shared("settings.accounts.setting.inherit")).tag(Self.inherit)
        ForEach(choices, id: \.value) { choice in
          Text(verbatim: label(choice.value)).tag(choice.value)
        }
      } label: {
        SettingLabel(label: heading, description: nil)
      }
      .pickerStyle(.menu)
      .disabled(busy)
      .confirmationDialog(
        confirming.map { copy("confirm.\($0).title") ?? label($0) } ?? "",
        isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
        titleVisibility: .visible
      ) {
        if let picked = confirming {
          Button(label(picked), role: .destructive) { save(picked) }
        }
      } message: {
        if let picked = confirming {
          Text(
            verbatim: copy("confirm.\(picked).consequence") ?? copy("confirm.\(picked).message")
              ?? l.shared(
                "settings.accounts.setting.confirmMessage", heading, label(picked),
                l.isolated(l.providerLabel(agent, client.store.providers))))
        }
      }
      if let summary = summary(stored) { Footnote(text: summary) }
    }
  }

  /// What the chosen value does, where the provider says.
  private func summary(_ stored: String?) -> String? {
    guard let stored else { return copy("inheritSummary") ?? copy("inheritDescription") }
    return copy("choice.\(stored).summary") ?? copy("choice.\(stored).description")
  }

  private func choose(_ picked: String) {
    if picked != Self.inherit, choices.first(where: { $0.value == picked })?.confirm == true {
      confirming = picked
      return
    }
    save(picked == Self.inherit ? nil : picked)
  }

  private func save(_ value: String?) {
    busy = true
    Task {
      _ = await client.performAndWait(
        AccountRequests.setProviderSetting(agent: agent, setting: descriptor.id, value.map { .string($0) }),
        failureTitle: copy("saveFailedTitle") ?? l.shared("settings.accounts.setting.saveFailedTitle"))
      busy = false
    }
  }
}

/// The version of an agent's CLI, how it was installed and its update (`AgentCliVersionSetting.tsx`,
/// `AgentCliUpdateAlerts.tsx`). Update runs in the background and is allowed ten minutes; one that this device started
/// and that failed is reported in an alert when it ends.
struct CliVersionSection: View {
  let client: DeviceClient
  var agent: String
  @Environment(\.localizer) private var l
  @State private var asked: CliVersion.Asked?

  var body: some View {
    let status = client.store.agentCliStatuses[agent]
    let running = CliVersion.isRunning(status, asked: asked)
    let label = l.providerLabel(agent, client.store.providers)
    Section {
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: sentence(CliVersion.sentence(status, running: running)))
        if let status, let method = Self.methodKey(status.installMethod) {
          Footnote(text: l.shared("settings.accounts.cli.method.\(method)"))
        }
        ForEach(CliVersion.problems(status), id: \.code) { problem in
          Label {
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: Self.problemText(problem, agent: label, l)).font(.footnote)
              if let detail = problem.detail, !detail.isEmpty {
                Text(verbatim: detail).font(.caption.monospaced()).foregroundStyle(.secondary)
              }
            }
          } icon: {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
          }
        }
      }
      if CliVersion.canUpdate(status, running: running) {
        Button {
          update(status)
        } label: {
          HStack {
            Text(verbatim: l.shared("settings.accounts.cli.update"))
            if running { Spacer(); ProgressView() }
          }
        }
        .disabled(running)
      }
    } header: {
      Text(verbatim: l.shared("settings.accounts.cli.label"))
    } footer: {
      Text(verbatim: l.shared("settings.accounts.cli.helpText"))
    }
    .onChange(of: status?.update) { _, update in settle(update, label: label) }
  }

  private func sentence(_ sentence: CliVersion.Sentence) -> String {
    switch sentence {
    case .checking: l.shared("settings.accounts.cli.checking")
    case .updating: l.shared("settings.accounts.cli.updating")
    case .unreadable: l.shared("settings.accounts.cli.unreadable")
    case .available(let version, let latest):
      l.shared("settings.accounts.cli.available", l.isolated(version), l.isolated(latest))
    case .upToDate(let version): l.shared("settings.accounts.cli.upToDate", l.isolated(version))
    case .installed(let version): l.shared("settings.accounts.cli.installed", l.isolated(version))
    }
  }

  private static func methodKey(_ method: ControlOutput.CliInstallMethod) -> String? {
    switch method {
    case .native: "native"
    case .npm: "npm"
    case .homebrew: "homebrew"
    case .unknown: "unknown"
    case .unrecognized: nil
    }
  }

  /// A problem's words: the app's wording of its code where the code needs no parameters or only the agent's name,
  /// else the code itself.
  static func problemText(_ problem: CliVersion.Problem, agent: String, _ l: Localizer) -> String {
    switch problem.code {
    case "agent_cli_latest_failed", "agent_cli_latest_unreadable":
      return l.shared("daemon.\(problem.code)")
    case "agent_cli_update_timed_out":
      return l.shared("daemon.agent_cli_update_timed_out.summary", l.isolated(agent))
    default:
      return l.shared("daemon.agent_cli_update_failed.summary", l.isolated(agent))
    }
  }

  private func update(_ status: ControlOutput.AgentCliStatus?) {
    guard asked == nil else { return }
    asked = CliVersion.Asked(from: status?.update?.startedAt)
    Task {
      let ok = await client.performAndWait(
        AccountRequests.updateCLI(agent), failureTitle: l.shared("settings.accounts.cli.updateFailedTitle"))
      if !ok { asked = nil }
    }
  }

  /// An update this device asked for that has ended: forgotten, and reported when it failed.
  private func settle(_ update: ControlOutput.AgentCliUpdate?, label: String) {
    guard let asked, let update, update.state != .running, update.startedAt != asked.from else { return }
    self.asked = nil
    guard update.state == .failed else { return }
    let problem = CliVersion.Problem(code: update.error ?? "agent_cli_update_failed", detail: update.detail)
    let message = [Self.problemText(problem, agent: label, l), update.detail].compactMap { $0 }.joined(separator: "\n")
    client.report(
      DaemonError(code: problem.code, params: ["agent": label], message: message),
      title: l.shared("settings.accounts.cli.updateFailedTitle"))
  }
}
