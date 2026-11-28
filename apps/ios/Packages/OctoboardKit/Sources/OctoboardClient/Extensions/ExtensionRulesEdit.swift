import Foundation
import Observation
import OctoboardProtocol

/// The assignment rules of one package as they stand now, kept current while `follow` runs: ported from the desktop
/// window's `usePackageRules`. Asked for at the start and after every `snapshot`, and replaced by each broadcast of
/// that package's rules; a broadcast that arrives while an ask is out is newer than its reply, which is then dropped.
@MainActor
@Observable
public final class PackageRulesModel {
  /// Where the rules stand: asked for and not answered yet, held with the revision they are at and the most rules a
  /// package can have (the daemon's), or failed: refused (the package is gone, say), with the refusal, or lost with the
  /// connection, without one.
  public enum State: Equatable, Sendable {
    case loading
    case ready(rules: [ControlOutput.ExtensionRule], revision: Int, maxRules: Int)
    case failed(DaemonError?)
  }

  public let `extension`: String
  public private(set) var state = State.loading
  public private(set) var retrying = false
  @ObservationIgnored private var broadcasts = 0

  public init(extension: String) {
    self.extension = `extension`
  }

  public func follow(_ client: DeviceClient) async {
    let token = client.addObserver { [weak self] event in self?.take(event, client: client) }
    defer { client.removeObserver(token) }
    await load(client)
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(3_600))
    }
  }

  /// Asks for the rules (again, as Try again does).
  public func load(_ client: DeviceClient, retry: Bool = false) async {
    let seen = broadcasts
    if retry { retrying = true }
    defer { retrying = false }
    do {
      guard
        case .extensionRules(let reply) = try await client.request(.getExtensionRules(.init(extension: self.extension)))
      else { return }
      if broadcasts == seen {
        state = .ready(rules: reply.rules, revision: reply.revision, maxRules: reply.maxRules)
      }
    } catch {
      if case .ready = state { return }
      if case .daemon(let refusal)? = error as? RequestError { state = .failed(refusal) } else { state = .failed(nil) }
    }
  }

  func take(_ event: ControlOutput.Event, client: DeviceClient?) {
    switch event {
    case .snapshot:
      if let client { Task { await load(client) } }
    case .extensionRules(let told) where told.id == nil && told.extension == self.extension:
      broadcasts += 1
      state = .ready(rules: told.rules, revision: told.revision, maxRules: told.maxRules)
    default:
      break
    }
  }
}

/// A rule as the Rules dialog edits it. `chosenConsoles` is kept while `consoles` says every console, and `chosen`
/// while `agents` says every agent, so switching back and forth does not lose the choice.
public struct RuleDraft: Identifiable, Equatable, Sendable {
  /// Every console or agent, or those chosen.
  public enum Scope: Hashable, Sendable { case every, chosen }

  public var id: Int
  public var consoles: Scope
  /// The consoles the rule matches while `consoles` is chosen, any that are gone among them.
  public var chosenConsoles: [String]
  public var kinds: ControlOutput.ExtensionSessionKinds
  public var agents: Scope
  public var chosen: [String]

  public init(
    id: Int, consoles: Scope = .every, chosenConsoles: [String] = [],
    kinds: ControlOutput.ExtensionSessionKinds = .both, agents: Scope = .every, chosen: [String] = []
  ) {
    self.id = id
    self.consoles = consoles
    self.chosenConsoles = chosenConsoles
    self.kinds = kinds
    self.agents = agents
    self.chosen = chosen
  }

  init(_ rule: ControlOutput.ExtensionRule, id: Int) {
    let kinds: ControlOutput.ExtensionSessionKinds =
      switch rule.sessionKinds {
      case .console: .console
      case .project: .project
      default: .both
      }
    self.init(
      id: id, consoles: rule.consoleIds == nil ? .every : .chosen, chosenConsoles: rule.consoleIds ?? [], kinds: kinds,
      agents: rule.agents == nil ? .every : .chosen, chosen: rule.agents ?? [])
  }

  /// The rule as `set_extension_rules` takes it.
  public var rule: ControlInput.ExtensionRule {
    ControlInput.ExtensionRule(
      consoleIds: consoles == .chosen ? chosenConsoles : nil,
      sessionKinds: ControlInput.ExtensionSessionKinds(rawValue: kinds.rawValue),
      agents: agents == .chosen ? chosen : nil)
  }

  /// Whether the rule names chosen consoles but none: held at Save with a message under its consoles.
  public var lacksConsoles: Bool { consoles == .chosen && chosenConsoles.isEmpty }

  /// Whether the rule names chosen agents but none: held at Save with a message under its agents.
  public var lacksAgents: Bool { agents == .chosen && chosen.isEmpty }

  /// Ticks the consoles `ids` when none of them is ticked, else unticks them all (the consoles that are gone are one
  /// choice, as they cannot be told apart).
  public mutating func toggleConsoles(_ ids: [String]) {
    if ids.contains(where: chosenConsoles.contains) {
      chosenConsoles.removeAll { ids.contains($0) }
    } else {
      chosenConsoles += ids
    }
  }
}

/// The Rules dialog's edits of a package's rules, ported from the desktop window's `ExtensionRulesDialog.tsx`: the
/// drafts are the rules as held until the first edit, which starts from them and keeps the revision they were at, so a
/// save names it as `base_revision` and rules changed elsewhere meanwhile are never replaced unseen.
public struct RulesEdit: Equatable, Sendable {
  /// The edited drafts and the revision the edits started from; nil before the first edit.
  public private(set) var edited: (drafts: [RuleDraft], revision: Int)?
  /// Whether the daemon refused the last save because the rules changed meanwhile.
  public var refused = false
  private var nextID = 0

  public init() {}

  public static func == (lhs: RulesEdit, rhs: RulesEdit) -> Bool {
    lhs.edited?.drafts == rhs.edited?.drafts && lhs.edited?.revision == rhs.edited?.revision
      && lhs.refused == rhs.refused && lhs.nextID == rhs.nextID
  }

  /// The drafts shown: the edits, else the rules as held.
  public func drafts(_ held: PackageRulesModel.State) -> [RuleDraft] {
    if let edited { return edited.drafts }
    guard case .ready(let rules, _, _) = held else { return [] }
    return rules.enumerated().map { RuleDraft($1, id: $0) }
  }

  /// Whether the rules changed elsewhere since the edits began, as a broadcast says or the daemon refused the save
  /// for. While a save is out (`saving`), the revision's move is that save's own broadcast.
  public func changedElsewhere(_ held: PackageRulesModel.State, saving: Bool) -> Bool {
    if refused { return true }
    guard !saving, let edited, case .ready(_, let revision, _) = held else { return false }
    return revision != edited.revision
  }

  /// Replaces the drafts with `drafts`; nothing until the rules are known.
  public mutating func edit(_ drafts: [RuleDraft], held: PackageRulesModel.State) {
    guard case .ready(_, let revision, _) = held else { return }
    edited = (drafts, edited?.revision ?? revision)
  }

  /// Changes the draft `id`.
  public mutating func change(_ id: Int, held: PackageRulesModel.State, _ apply: (inout RuleDraft) -> Void) {
    edit(
      drafts(held).map { draft in
        var changed = draft
        if draft.id == id { apply(&changed) }
        return changed
      }, held: held)
  }

  public mutating func remove(_ id: Int, held: PackageRulesModel.State) {
    edit(drafts(held).filter { $0.id != id }, held: held)
  }

  /// Adds a rule matching console and project sessions of every console and every agent.
  public mutating func add(held: PackageRulesModel.State) {
    guard case .ready(let rules, _, _) = held else { return }
    nextID = max(nextID, rules.count, (edited?.drafts.map(\.id).max() ?? -1) + 1)
    let draft = RuleDraft(id: nextID)
    nextID += 1
    edit(drafts(held) + [draft], held: held)
  }

  /// Whether Add rule is offered: below the daemon's limit.
  public func canAdd(_ held: PackageRulesModel.State) -> Bool {
    guard case .ready(_, _, let maxRules) = held else { return false }
    return drafts(held).count < maxRules
  }

  /// Drops the edits for the rules as they stand, as Reload does.
  public mutating func reload() {
    edited = nil
    refused = false
  }

  /// The save of the drafts, with the revision the edits started from; nil until the rules are known, while they
  /// changed elsewhere, or while a rule lacks consoles or agents.
  public func save(extension id: String, held: PackageRulesModel.State) -> ControlInput.RequestBody? {
    guard case .ready(_, let revision, _) = held, !changedElsewhere(held, saving: false) else { return nil }
    let drafts = drafts(held)
    guard !drafts.contains(where: { $0.lacksConsoles || $0.lacksAgents }) else { return nil }
    return .setExtensionRules(
      .init(extension: id, rules: drafts.map(\.rule), baseRevision: edited?.revision ?? revision))
  }

  /// Whether a save's refusal is the daemon saying the rules changed meanwhile, which keeps the edits.
  public static func isChangedElsewhere(_ error: RequestError) -> Bool {
    if case .daemon(let error) = error { return error.code == "extension_rules_changed" }
    return false
  }

  /// A console a rule's chosen list offers: the ids it ticks and its label, nil for the consoles that are gone.
  public struct ConsoleChoice: Equatable, Sendable {
    public var ids: [String]
    public var name: String?
  }

  /// The consoles a rule's chosen list offers: those the daemon holds, in `held`'s order, then, as one choice, every
  /// console the draft names that is gone.
  public static func consoleChoices(held: [ControlOutput.Console], draft: RuleDraft) -> [ConsoleChoice] {
    let known = Set(held.map(\.id))
    let gone = draft.chosenConsoles.filter { !known.contains($0) }
    return held.map { ConsoleChoice(ids: [$0.id], name: $0.name) } + (gone.isEmpty ? [] : [ConsoleChoice(ids: gone)])
  }

  /// The agents a rule's chosen list offers: those Settings lists, then any a draft names that it does not.
  public static func agentChoices(listed: [String], draft: RuleDraft) -> [String] {
    listed + draft.chosen.filter { !listed.contains($0) }
  }
}
