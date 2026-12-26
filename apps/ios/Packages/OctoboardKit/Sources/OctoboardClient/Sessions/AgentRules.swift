import Foundation
import OctoboardProtocol

/// Which agents a dialog lists and which of them a session may start on: a port of the desktop UI's `agents/agents.ts`.
/// The set of agents is what the daemon serves (`ProviderInfo`); nothing here names one.
public enum AgentRules {
  /// The ids of the providers the daemon serves, in its registry order.
  public static func served(_ providers: [ControlOutput.ProviderInfo]) -> [String] {
    providers.map(\.id)
  }

  /// Whether availability has been determined and found the agent missing; never while it has not been determined.
  public static func isUnavailable(_ context: LaunchContext, _ agent: String) -> Bool {
    context.availability[agent] == .unavailable
  }

  /// Whether the agent is among the added ones (every agent while the daemon has not decided the list).
  public static func isAdded(_ context: LaunchContext, _ agent: String) -> Bool {
    context.addedAgents?.contains(agent) ?? true
  }

  /// Whether the agent may be picked where a session is to run: added and not known to be missing.
  public static func isPickable(_ context: LaunchContext, _ agent: String) -> Bool {
    isAdded(context, agent) && !isUnavailable(context, agent)
  }

  /// The added agents (all served ones while the list is undecided), in order.
  static func listed(_ added: [String]?, _ served: [String]) -> [String] {
    added ?? served
  }

  /// Every served agent: the added ones in their order, then the others in the registry's.
  public static func inListingOrder(_ added: [String]?, _ served: [String]) -> [String] {
    let first = listed(added, served)
    return first + served.filter { !first.contains($0) }
  }

  /// The agents that may be picked, in the order they were added.
  public static func pickable(_ context: LaunchContext) -> [String] {
    listed(context.addedAgents, served(context.providers)).filter { isPickable(context, $0) }
  }

  /// Why no session can be started, nil while one can: no agent is both added and installed. `add` when an agent not
  /// known to be missing is waiting to be added, else `install`. Never set before the daemon has served its providers.
  public enum NoAgent: Sendable { case add, install }

  /// `counts` narrows the agents that count (the usage panel counts only those with a plan quota).
  public static func noAgent(_ context: LaunchContext, counts: (String) -> Bool = { _ in true }) -> NoAgent? {
    guard !context.providers.isEmpty, !pickable(context).contains(where: counts) else { return nil }
    return served(context.providers).contains { counts($0) && !isUnavailable(context, $0) } ? .add : .install
  }
}

/// A launch's model, effort and compatibility switches as a dialog resolves them: a port of the desktop UI's
/// `agents/agentLaunchSettings.ts`, `launchCompatibility.ts` and the launch helpers of `agents/agents.ts`.
public enum LaunchRules {
  /// Session launch values explicitly chosen in a dialog; an absent field follows the parent launch.
  public struct Overrides: Equatable, Sendable {
    public var model: Tristate<String> = .absent
    public var effort: Tristate<String> = .absent
    /// Switches by setting id: `true` or `false` holds that value, `nil` goes back to following.
    public var compatibility: [String: Bool?] = [:]

    public init() {}

    public var isEmpty: Bool { model.isAbsent && effort.isAbsent && compatibility.isEmpty }
  }

  /// A launch with nothing set.
  public static let none = ControlOutput.Launch(model: nil, effort: nil, compatibility: [:])

  /// A stored model as the pickers show it: a spelling the provider has retired stands for no model.
  public static func shownModel(_ display: ControlOutput.ModelDisplay?, _ model: String?) -> String? {
    guard let model, !(display?.retired.contains(model) ?? false) else { return nil }
    return model
  }

  static func workspaceProjectLaunch(_ workspace: ControlOutput.Workspace, _ agent: String) -> ControlOutput.Launch {
    workspace.projectSessionLaunch[agent] ?? none
  }

  /// What a session of `agent` takes when it chooses nothing: a project session's project value, else its workspace's
  /// project session one; a hub session's hub session one.
  public static func inherited(
    workspace: ControlOutput.Workspace, project: ControlOutput.Project?, agent: String,
    display: ControlOutput.ModelDisplay?, projectSession: Bool
  ) -> ControlOutput.Launch {
    if let project {
      let fallback = workspaceProjectLaunch(workspace, agent)
      let own = project.launch[agent] ?? none
      return ControlOutput.Launch(
        model: shownModel(display, own.model) ?? shownModel(display, fallback.model),
        effort: own.effort ?? fallback.effort,
        compatibility: fallback.compatibility.merging(own.compatibility) { _, own in own })
    }
    let launch = projectSession ? workspaceProjectLaunch(workspace, agent) : (workspace.launch[agent] ?? none)
    return ControlOutput.Launch(
      model: shownModel(display, launch.model), effort: launch.effort, compatibility: launch.compatibility)
  }

  /// `inherited` with each value an override sets: absent follows `inherited`, `null` is the agent's own default.
  public static func applying(_ inherited: ControlOutput.Launch, _ overrides: Overrides) -> ControlOutput.Launch {
    var compatibility = inherited.compatibility
    for (setting, value) in overrides.compatibility {
      if let value { compatibility[setting] = value }
    }
    func resolve(_ own: Tristate<String>, _ inherited: String?) -> String? {
      switch own {
      case .absent: inherited
      case .null: nil
      case .value(let value): value
      }
    }
    return ControlOutput.Launch(
      model: resolve(overrides.model, inherited.model), effort: resolve(overrides.effort, inherited.effort),
      compatibility: compatibility)
  }

  /// The agent's switches that follow another agent's configuration, in the provider's declared order.
  public static func compatibilitySettings(
    _ providers: [ControlOutput.ProviderInfo], _ agent: String
  ) -> [ControlOutput.SettingDescriptor] {
    providers.first { $0.id == agent }?.settings.filter { $0.compatibilityWith != nil } ?? []
  }

  /// The effective agent-level value of a switch: the stored one, else the descriptor's default.
  public static func switchValue(
    _ descriptor: ControlOutput.SettingDescriptor, stored: ControlOutput.SettingValue?
  ) -> Bool {
    if case .bool(let value)? = stored { return value }
    if case .switch(let kind) = descriptor.kind { return kind.default == .on }
    return false
  }

  /// The reasoning effort levels the agent's models accept. A chosen model that is listed gets exactly its own, and an
  /// empty list means it takes none; otherwise the levels of every listed model, in order, each once.
  public static func effortLevels(_ models: [ControlOutput.AgentModel], model: String?) -> (
    levels: [String], none: Bool
  ) {
    if let chosen = models.first(where: { $0.id == model })?.efforts { return (chosen, chosen.isEmpty) }
    var seen = Set<String>()
    return (models.flatMap(\.efforts).filter { seen.insert($0).inserted }, false)
  }

  /// A launch-setting picker's options: the agent's own list, with a stored value no longer in it kept on the end so
  /// the dialog never silently changes it; `listed` says the list is known, when it is marked as not in it.
  public struct Option: Equatable, Identifiable, Sendable {
    public var value: String
    public var label: String
    public var detail: String?
    public var unavailable: Bool = false
    public var unlisted: Bool = false
    public var id: String { value }

    public init(
      value: String, label: String, detail: String? = nil, unavailable: Bool = false, unlisted: Bool = false
    ) {
      self.value = value
      self.label = label
      self.detail = detail
      self.unavailable = unavailable
      self.unlisted = unlisted
    }
  }

  public static func options(_ known: [Option], current: String?, listed: Bool) -> [Option] {
    guard let current, !current.isEmpty, !known.contains(where: { $0.value == current }) else { return known }
    return known + [Option(value: current, label: current, unlisted: listed)]
  }

  /// A listed model as a picker option: its name, the concrete version it stands for, and whether the account may use
  /// it.
  public static func modelOption(_ model: ControlOutput.AgentModel) -> Option {
    Option(
      value: model.id, label: model.name, detail: model.version.flatMap { $0.isEmpty ? nil : $0 },
      unavailable: model.available == false)
  }

  /// The edits that differ from what the pickers started on, so a value another window already made is not sent.
  public static func changed(from start: ControlOutput.Launch, picked: Overrides) -> Overrides {
    var edits = Overrides()
    var effective = start.compatibility
    for (setting, value) in picked.compatibility {
      if let value { effective[setting] = value } else { effective.removeValue(forKey: setting) }
    }
    for setting in Set(effective.keys).union(start.compatibility.keys)
    where effective[setting] != start.compatibility[setting] {
      edits.compatibility[setting] = .some(effective[setting])
    }
    if !picked.model.isAbsent, picked.model.value != start.model || picked.model == .null && start.model != nil {
      edits.model = picked.model
    }
    if !picked.effort.isAbsent, picked.effort.value != start.effort || picked.effort == .null && start.effort != nil {
      edits.effort = picked.effort
    }
    return edits
  }
}
