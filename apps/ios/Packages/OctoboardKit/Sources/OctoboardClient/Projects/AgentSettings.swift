import Foundation
import OctoboardProtocol

// The per-agent settings a workspace or project dialog holds (accounts, model, reasoning effort, compatibility
// switches), their diff into a request and their versioned paths: a port of the UI's `agents/agentFields.ts`. Which
// agents and switches exist is the daemon's; nothing here names one.

/// One scalar of a launch as a form holds it: a model or effort (text) or a compatibility switch (flag); nil is unset.
public enum LaunchValue: Equatable, Sendable {
  case text(String?)
  case flag(Bool?)
}

/// Per-agent launch settings as a dialog holds them. An agent a map lacks has nothing set.
public enum AgentLaunches {
  public typealias Map = [String: ControlOutput.Launch]

  public static func launch(_ map: Map, _ agent: String) -> ControlOutput.Launch {
    map[agent] ?? LaunchRules.none
  }

  /// The value at a launch field of `agent`: its `key` (`model`, `effort` or `compatibility`) and, for the last, the
  /// switch.
  public static func value(_ map: Map, agent: String, key: String, setting: String?) -> LaunchValue {
    let own = launch(map, agent)
    switch key {
    case "model": return .text(own.model)
    case "effort": return .text(own.effort)
    default: return .flag(setting.flatMap { own.compatibility[$0] })
    }
  }

  public static func set(_ map: inout Map, agent: String, key: String, setting: String?, _ value: LaunchValue) {
    var own = launch(map, agent)
    switch (key, value) {
    case ("model", .text(let text)): own.model = text
    case ("effort", .text(let text)): own.effort = text
    case ("compatibility", .flag(let flag)):
      if let setting { own.compatibility[setting] = flag }
    default: return
    }
    map[agent] = own
  }

  public static func setModel(_ map: inout Map, agent: String, _ model: String?) {
    set(&map, agent: agent, key: "model", setting: nil, .text(model))
  }

  public static func setEffort(_ map: inout Map, agent: String, _ effort: String?) {
    set(&map, agent: agent, key: "effort", setting: nil, .text(effort))
  }

  public static func setSwitch(_ map: inout Map, agent: String, setting: String, _ value: Bool?) {
    set(&map, agent: agent, key: "compatibility", setting: setting, .flag(value))
  }

  /// The versioned paths of a launch map under `prefix` (`launch`, `project_session_launch`): every agent and switch
  /// any of `maps` holds or `versions` names, so a field the user starts editing later is covered.
  public static func paths(prefix: String, maps: [Map], versions: [String: Int]) -> [String] {
    var agents = Set(maps.flatMap { $0.keys })
    var settings: [String: Set<String>] = [:]
    for map in maps {
      for (agent, launch) in map { settings[agent, default: []].formUnion(launch.compatibility.keys) }
    }
    for path in versions.keys {
      let parsed = FieldPath(path)
      guard parsed.field == prefix, let agent = parsed.member else { continue }
      agents.insert(agent)
      if parsed.key == "compatibility", let setting = parsed.setting { settings[agent, default: []].insert(setting) }
    }
    return agents.sorted().flatMap { agent in
      ["\(prefix).\(agent).model", "\(prefix).\(agent).effort"]
        + (settings[agent] ?? []).sorted().map { "\(prefix).\(agent).compatibility.\($0)" }
    }
  }

  /// What `current` changes from `initial`, as an update: a value back to unset is an explicit `null`, never an omitted
  /// field, since omitting it would leave the old value while the picker says otherwise.
  public static func changes(current: Map, initial: Map) -> [String: ControlInput.LaunchChange] {
    var result: [String: ControlInput.LaunchChange] = [:]
    for agent in Set(current.keys).union(initial.keys).sorted() {
      let now = launch(current, agent)
      let before = launch(initial, agent)
      var change = ControlInput.LaunchChange()
      if now.model != before.model { change.model = now.model.map { .value($0) } ?? .null }
      if now.effort != before.effort { change.effort = now.effort.map { .value($0) } ?? .null }
      var switches: [String: Bool?] = [:]
      for setting in Set(now.compatibility.keys).union(before.compatibility.keys)
      where now.compatibility[setting] != before.compatibility[setting] {
        switches.updateValue(now.compatibility[setting], forKey: setting)
      }
      if !switches.isEmpty { change.compatibility = switches }
      if !change.model.isAbsent || !change.effort.isAbsent || change.compatibility != nil { result[agent] = change }
    }
    return result
  }

  /// The launch of a record about to be created: only what is set, an agent with nothing set left out.
  public static func creation(_ map: Map) -> [String: ControlInput.Launch] {
    var result: [String: ControlInput.Launch] = [:]
    for (agent, launch) in map {
      let model = launch.model.flatMap { $0.isEmpty ? nil : $0 }
      let effort = launch.effort.flatMap { $0.isEmpty ? nil : $0 }
      guard model != nil || effort != nil || !launch.compatibility.isEmpty else { continue }
      result[agent] = ControlInput.Launch(
        model: model.map { .value($0) } ?? .absent, effort: effort.map { .value($0) } ?? .absent,
        compatibility: launch.compatibility.isEmpty ? nil : launch.compatibility)
    }
    return result
  }

  /// The paths a set of launch changes names, each as it is on the record.
  public static func paths(prefix: String, changes: [String: ControlInput.LaunchChange]) -> [String] {
    changes.keys.sorted().flatMap { agent -> [String] in
      let change = changes[agent]!
      return (change.model.isAbsent ? [] : ["\(prefix).\(agent).model"])
        + (change.effort.isAbsent ? [] : ["\(prefix).\(agent).effort"])
        + (change.compatibility ?? [:]).keys.sorted().map { "\(prefix).\(agent).compatibility.\($0)" }
    }
  }
}

/// A project's per-agent accounts: inheriting the workspace's reference, the agent's default account, or a named one.
public enum ProjectAccounts {
  public typealias Map = [String: ControlOutput.ProjectAccount]

  public static func account(_ map: Map, _ agent: String) -> ControlOutput.ProjectAccount {
    map[agent] ?? .inherit
  }

  static func input(_ account: ControlOutput.ProjectAccount) -> ControlInput.ProjectAccount? {
    switch account {
    case .inherit: .inherit
    case .default: .default
    case .account(let named): .account(.init(id: named.id))
    case .unrecognized: nil
    }
  }

  /// What `current` changes from `initial`: a change back to inheriting is an explicit `null`.
  public static func changes(current: Map, initial: Map) -> [String: ControlInput.ProjectAccount?] {
    var result: [String: ControlInput.ProjectAccount?] = [:]
    for agent in Set(current.keys).union(initial.keys).sorted() {
      let now = account(current, agent)
      guard now != account(initial, agent) else { continue }
      result.updateValue(now == .inherit ? nil : input(now), forKey: agent)
    }
    return result
  }

  /// The accounts of a project about to be created: only the ones that are not inheriting.
  public static func creation(_ map: Map) -> [String: ControlInput.ProjectAccount?] {
    var result: [String: ControlInput.ProjectAccount?] = [:]
    for (agent, account) in map where account != .inherit {
      if let input = input(account) { result.updateValue(input, forKey: agent) }
    }
    return result
  }

  /// The versioned paths of the accounts: every agent `maps` hold or `versions` name.
  public static func paths(maps: [Map], versions: [String: Int]) -> [String] {
    var agents = Set(maps.flatMap { $0.keys })
    for path in versions.keys {
      let parsed = FieldPath(path)
      if parsed.field == "accounts", let agent = parsed.member { agents.insert(agent) }
    }
    return agents.sorted().map { "accounts.\($0)" }
  }
}

/// A project's own git workflow items; each follows the application-wide value until set.
public enum GitWorkflowItem: String, CaseIterable, Sendable {
  case development
  case squashBeforeDelivery = "squash_before_delivery"
  case rebaseBeforeDelivery = "rebase_before_delivery"
  case delivery
  case revertGate = "revert_gate"

  public var path: String { "git_workflow.\(rawValue)" }

  init?(path: FieldPath) {
    guard path.field == "git_workflow", let member = path.member else { return nil }
    self.init(rawValue: member)
  }
}

/// A git workflow override as a form holds it: `nil` per item follows the application-wide value.
public enum GitWorkflowValue: Equatable, Sendable {
  case development(ControlOutput.GitDevelopment?)
  case delivery(ControlOutput.GitDelivery?)
  case flag(Bool?)
}

extension ControlOutput.GitWorkflowOverride {
  public func value(_ item: GitWorkflowItem) -> GitWorkflowValue {
    switch item {
    case .development: .development(development)
    case .delivery: .delivery(delivery)
    case .squashBeforeDelivery: .flag(squashBeforeDelivery)
    case .rebaseBeforeDelivery: .flag(rebaseBeforeDelivery)
    case .revertGate: .flag(revertGate)
    }
  }

  public mutating func set(_ item: GitWorkflowItem, _ value: GitWorkflowValue) {
    switch (item, value) {
    case (.development, .development(let next)): development = next
    case (.delivery, .delivery(let next)): delivery = next
    case (.squashBeforeDelivery, .flag(let next)): squashBeforeDelivery = next
    case (.rebaseBeforeDelivery, .flag(let next)): rebaseBeforeDelivery = next
    case (.revertGate, .flag(let next)): revertGate = next
    default: break
    }
  }

  /// The items `self` changes from `initial`, as an update: `null` goes back to following the application-wide value.
  public func changes(from initial: ControlOutput.GitWorkflowOverride) -> ControlInput.GitWorkflowOverrideChanges {
    var result = ControlInput.GitWorkflowOverrideChanges()
    func tri<T, U>(_ now: T?, _ before: T?, _ convert: (T) -> U) -> Tristate<U> where T: Equatable {
      now == before ? .absent : (now.map { .value(convert($0)) } ?? .null)
    }
    result.development = tri(development, initial.development) { ControlInput.GitDevelopment(rawValue: $0.rawValue) }
    result.delivery = tri(delivery, initial.delivery) { ControlInput.GitDelivery(rawValue: $0.rawValue) }
    result.squashBeforeDelivery = tri(squashBeforeDelivery, initial.squashBeforeDelivery) { $0 }
    result.rebaseBeforeDelivery = tri(rebaseBeforeDelivery, initial.rebaseBeforeDelivery) { $0 }
    result.revertGate = tri(revertGate, initial.revertGate) { $0 }
    return result
  }

  /// The override of a project about to be created: only the items set to a value of their own.
  public var creation: ControlInput.GitWorkflowOverride? {
    let changes = self.changes(from: ControlOutput.GitWorkflowOverride())
    var result = ControlInput.GitWorkflowOverride()
    result.development = changes.development
    result.delivery = changes.delivery
    result.squashBeforeDelivery = changes.squashBeforeDelivery
    result.rebaseBeforeDelivery = changes.rebaseBeforeDelivery
    result.revertGate = changes.revertGate
    let any = [
      !changes.development.isAbsent, !changes.delivery.isAbsent, !changes.squashBeforeDelivery.isAbsent,
      !changes.rebaseBeforeDelivery.isAbsent, !changes.revertGate.isAbsent,
    ].contains(true)
    return any ? result : nil
  }
}

extension ControlInput.GitWorkflowOverrideChanges {
  /// The versioned paths of the items this change names.
  public var paths: [String] {
    var result: [String] = []
    if !development.isAbsent { result.append(GitWorkflowItem.development.path) }
    if !squashBeforeDelivery.isAbsent { result.append(GitWorkflowItem.squashBeforeDelivery.path) }
    if !rebaseBeforeDelivery.isAbsent { result.append(GitWorkflowItem.rebaseBeforeDelivery.path) }
    if !delivery.isAbsent { result.append(GitWorkflowItem.delivery.path) }
    if !revertGate.isAbsent { result.append(GitWorkflowItem.revertGate.path) }
    return result
  }

  public var isEmpty: Bool { paths.isEmpty }
}
