import Foundation
import OctoboardProtocol

/// The Settings sections a configuration document carries settings of that this app can stand behind, in the order
/// Settings lists them. Keyboard shortcuts are the desktop window's: the phone has none, so its review draws no card
/// for them and an import never asks the daemon to apply them.
public enum ConfigurationSections {
  public static let all: [ControlInput.SettingsSection] = [.general, .agentBehavior, .git, .cleanup]

  /// The shared key of a section's name, as Settings names it.
  public static func label(_ section: ControlInput.SettingsSection) -> String {
    switch section {
    case .general: "settings.section.general"
    case .appearance: "settings.section.appearance"
    case .agentBehavior: "settings.section.agentPermissions"
    case .git: "settings.section.git"
    case .keyboardShortcuts: "settings.section.shortcuts"
    case .cleanup: "settings.section.cleanup"
    case .unrecognized: "settings.title"
    }
  }

  /// The section as the input side of the protocol names it.
  public static func input(_ section: ControlOutput.SettingsSection) -> ControlInput.SettingsSection {
    ControlInput.SettingsSection(rawValue: section.rawValue)
  }
}

/// One thing of a document the user chooses to import or not: its workspaces and projects, its Settings (within which
/// each carried section is chosen on its own), its accounts, or its connectors.
public enum ImportPart: String, CaseIterable, Sendable {
  case workspaces, settings, accounts, connectors
}

/// Where a project goes: the three directories the daemon works out, a directory the user points at, or nowhere.
public enum Placement: Hashable, Sendable {
  case exportedPath, defaultCloneDir, clone, directory, skip

  /// The choices the daemon offers for a project, in this order; the others are open to every project.
  static let offered: [Placement] = [.exportedPath, .defaultCloneDir, .clone]

  /// The shared key of the choice's name.
  public var labelKey: String {
    switch self {
    case .exportedPath: "configuration.import.choice.exportedPath"
    case .defaultCloneDir: "configuration.import.choice.defaultCloneDir"
    case .clone: "configuration.import.choice.clone"
    case .directory: "configuration.import.choice.directory"
    case .skip: "configuration.import.choice.skip"
    }
  }
}

/// What the review holds for one project: which way it is placed and, for `directory`, the path typed.
public struct ProjectRow: Equatable, Sendable {
  public var placement: Placement
  /// What the field holds.
  public var directory = ""
  /// Set once the user has chosen for the row: a row without it still follows the preselection.
  public var chosen = false

  /// The directory typed, which is what is judged and sent: surrounding spaces are no part of a path.
  public var typed: String { directory.trimmingCharacters(in: .whitespacesAndNewlines) }
}

/// What the review holds for one account of the document: `create` takes it as the daemon proposes it (a new account;
/// an existing one is used as it is and has no choice), `directory` puts it in the path typed, `leaveOut` skips it.
public struct AccountRow: Equatable, Sendable {
  public enum Choice: Equatable, Sendable { case create, directory, leaveOut }
  public var choice: Choice
  /// What the field holds.
  public var directory = ""

  /// The directory typed, which is what is judged and sent: surrounding spaces are no part of a path.
  public var typed: String { directory.trimmingCharacters(in: .whitespacesAndNewlines) }
}

/// What is wrong with a directory typed for a project or an account.
public enum DirectoryProblem: Equatable, Sendable { case empty, notAbsolute }

/// The review of an inspected configuration document: what the user chose to import and where each project and account
/// goes, and the request that applies it, as the desktop window's `importPlan.ts` and `useImportChoices` hold them.
public struct ImportReviewState: Equatable, Sendable {
  public typealias Inspection = ControlOutput.Event.ConfigurationInspected

  public private(set) var inspection: Inspection
  /// `[workspace][project]`, as the document is indexed, which is also how a resolution names a project.
  public var projects: [[ProjectRow]]
  /// `[agent][account]`, the account being its index among the document's accounts of that agent.
  public var accounts: [[AccountRow]]
  /// The agents the user unchecked, whose part of the document is not imported at all.
  public var leftOutAgents: Set<String> = []
  public var checked: [ImportPart: Bool]
  public var sectionsChecked: Set<ControlInput.SettingsSection>
  /// Whether the file's default clone directory is applied with the Git settings or this machine's own is kept.
  public var useCloneDir = true

  /// What a review opens on: the workspaces and projects checked, the settings not (they change how the machine behaves
  /// rather than add to what it holds) with every section they carry checked once they are, and the accounts checked
  /// when the file brings something for an agent.
  public init(_ inspection: Inspection) {
    self.inspection = inspection
    projects = inspection.workspaces.map { workspace in
      workspace.projects.map { ProjectRow(placement: Self.offeredDefault($0) ?? .skip) }
    }
    accounts = Self.initialAccounts(inspection.accounts)
    checked = [
      .workspaces: true, .settings: false, .accounts: Self.bringsAccounts(inspection.accounts), .connectors: true,
    ]
    sectionsChecked = Set(ConfigurationSections.all)
  }

  // MARK: Parts

  /// The sections the document carries that this app knows, in Settings order.
  public var carriedSections: [ControlInput.SettingsSection] {
    let carried = Set(inspection.settingsSections.map(ConfigurationSections.input))
    return ConfigurationSections.all.filter { carried.contains($0) }
  }

  /// The parts the document carries, in the order the review lists them; the connectors count as carried when the
  /// document carries at least one (a file exported with the connectors of an empty library carries none to import). A
  /// document with nothing in it at all still counts as carrying its (empty) workspaces.
  public var carriedParts: [ImportPart] {
    var parts: [ImportPart] = []
    let settings = !carriedSections.isEmpty
    let connectors = !(inspection.connectors ?? []).isEmpty
    if !inspection.workspaces.isEmpty || (inspection.accounts == nil && !connectors && !settings) {
      parts.append(.workspaces)
    }
    if settings { parts.append(.settings) }
    if inspection.accounts != nil { parts.append(.accounts) }
    if connectors { parts.append(.connectors) }
    return parts
  }

  /// The parts an import takes: the checked ones, or the one part a document carries alone, which has no checkbox
  /// because importing that file is importing that part.
  public var importedParts: [ImportPart] {
    carriedParts.count == 1 ? carriedParts : carriedParts.filter { checked[$0] == true }
  }

  /// The Settings sections an import applies: none unless the settings are among the parts imported, else the sections
  /// the document carries that are checked.
  public var importedSections: [ControlInput.SettingsSection] {
    importedParts.contains(.settings) ? carriedSections.filter { sectionsChecked.contains($0) } : []
  }

  /// Whether an import would do nothing: no workspaces, no accounts and no connectors, and the settings either not
  /// imported or with every section unchecked.
  public var nothingToImport: Bool {
    let parts = importedParts
    return !parts.contains(.workspaces) && !parts.contains(.accounts) && !parts.contains(.connectors)
      && importedSections.isEmpty
  }

  /// Whether a connector of the document cannot be created as it is, which marks the Connectors part.
  public var connectorsNeedAttention: Bool {
    (inspection.connectors ?? []).contains { $0.status == .invalid }
  }

  /// Whether the import takes the document's own default clone directory: the box for it is checked and the Git
  /// section is among those imported. The offers of the rows follow this.
  public var takesDocumentCloneDir: Bool { useCloneDir && importedSections.contains(.git) }

  // MARK: Projects

  /// The choice the daemon preselected for a project; a choice this build does not know is taken as none.
  static func offeredDefault(_ project: ControlOutput.InspectedProject) -> Placement? {
    switch project.default {
    case .exportedPath?: .exportedPath
    case .defaultCloneDir?: .defaultCloneDir
    case .clone?: .clone
    default: nil
    }
  }

  /// The directories a project's choices come to under the clone directory the import takes, with the preselected one.
  public func offers(workspace: Int, project: Int) -> (offers: ControlOutput.DirectoryOffers, preselected: Placement?) {
    let inspected = inspection.workspaces[workspace].projects[project]
    if takesDocumentCloneDir, let document = inspected.inDocumentCloneDir {
      let placement: Placement? =
        switch document.default {
        case .exportedPath?: .exportedPath
        case .defaultCloneDir?: .defaultCloneDir
        case .clone?: .clone
        default: nil
        }
      return (document.offers, placement)
    }
    return (inspected.offers, Self.offeredDefault(inspected))
  }

  /// The directory a placement of `workspace`'s `project` would use.
  public func offered(_ placement: Placement, workspace: Int, project: Int) -> String? {
    let offers = offers(workspace: workspace, project: project).offers
    switch placement {
    case .exportedPath: return offers.exportedPath
    case .defaultCloneDir: return offers.defaultCloneDir
    case .clone: return offers.clone
    case .directory, .skip: return nil
    }
  }

  /// The choices a project's state allows, in the order the review lists them. Pointing at a directory and leaving the
  /// project out are open to every project.
  public func placements(workspace: Int, project: Int) -> [Placement] {
    Placement.offered.filter { offered($0, workspace: workspace, project: project) != nil } + [.directory, .skip]
  }

  /// Whether the daemon found the project nowhere: nothing is offered, so it is left out unless a directory is chosen.
  public func isNotFound(workspace: Int, project: Int) -> Bool {
    offers(workspace: workspace, project: project).preselected == nil
  }

  /// Moves the rows after the offers changed (the clone directory choice, or a fresh inspection of the same document):
  /// a row the user never touched follows the new preselected choice, or is left out where there is none; a row the
  /// user chose for keeps its choice, unless the new offers lack it, which goes to the new preselected choice too.
  public mutating func followOffers() {
    for workspace in projects.indices {
      for project in projects[workspace].indices {
        let now = offers(workspace: workspace, project: project)
        let fallback = now.preselected ?? .skip
        var row = projects[workspace][project]
        if !row.chosen {
          row.placement = fallback
        } else if Placement.offered.contains(row.placement)
          && offered(row.placement, workspace: workspace, project: project) == nil
        {
          row.placement = fallback
        }
        projects[workspace][project] = row
      }
    }
  }

  /// Puts `placement` on a project, which the user has now chosen for.
  public mutating func choose(_ placement: Placement, workspace: Int, project: Int) {
    projects[workspace][project].placement = placement
    projects[workspace][project].chosen = true
  }

  /// How many projects `placement` can be applied to: those whose state offers it, and every project for leaving it
  /// out.
  public func available(_ placement: Placement) -> Int {
    var count = 0
    for workspace in projects.indices {
      for project in projects[workspace].indices
      where placement == .skip || offered(placement, workspace: workspace, project: project) != nil {
        count += 1
      }
    }
    return count
  }

  /// `placement` on every project it is available for, which the user has now chosen for; a project it is not available
  /// for keeps its row.
  public mutating func chooseForAll(_ placement: Placement) {
    for workspace in projects.indices {
      for project in projects[workspace].indices
      where placement == .skip || offered(placement, workspace: workspace, project: project) != nil {
        choose(placement, workspace: workspace, project: project)
      }
    }
  }

  /// What the daemon takes as a directory the user pointed at: absolute on its host, or starting with `~/`.
  public static func isUsableDirectory(_ path: String, windows: Bool) -> Bool {
    HostPath.isAbsolute(path, windows: windows) || (path != "~" && HostPath.isHomeRelative(path, windows: windows))
  }

  /// What is wrong with a directory typed in a row that places in one, if anything.
  public static func problem(_ directory: String, windows: Bool) -> DirectoryProblem? {
    if directory.isEmpty { return .empty }
    return isUsableDirectory(directory, windows: windows) ? nil : .notAbsolute
  }

  public func problem(workspace: Int, project: Int, windows: Bool) -> DirectoryProblem? {
    let row = projects[workspace][project]
    return row.placement == .directory ? Self.problem(row.typed, windows: windows) : nil
  }

  /// Whether any project's row still has a directory the daemon would refuse.
  public func hasProjectProblem(windows: Bool) -> Bool {
    projects.indices.contains { workspace in
      projects[workspace].indices.contains { problem(workspace: workspace, project: $0, windows: windows) != nil }
    }
  }

  // MARK: Accounts

  /// Whether the accounts region brings something for an agent: an agent to add, an account, a default account's name
  /// or turned-off choice that the import would apply, or tags. A file whose accounts region holds only the three
  /// switches of the agent account settings starts unchecked like the settings.
  static func bringsAccounts(_ accounts: ControlOutput.InspectedAccounts?) -> Bool {
    guard let accounts else { return false }
    return !accounts.agentsToAdd.isEmpty
      || accounts.agents.contains {
        !$0.accounts.isEmpty || ($0.defaultNameApplies && $0.defaultName != nil) || $0.defaultDisabledApplies
      }
      || (accounts.agentSettings?.agentTags.values.contains { !$0.isEmpty } ?? false)
  }

  /// Every account that can be created as proposed on `create`, every one that cannot left out.
  static func initialAccounts(_ accounts: ControlOutput.InspectedAccounts?) -> [[AccountRow]] {
    (accounts?.agents ?? []).map { agent in
      agent.accounts.map { account in
        switch account.status {
        case .new, .existing: AccountRow(choice: .create)
        default: AccountRow(choice: .leaveOut)
        }
      }
    }
  }

  /// Whether an account is invalid for its name (taken, or blank), which no other directory fixes.
  public static func hasNameProblem(_ account: ControlOutput.InspectedAccount) -> Bool {
    guard account.status == .invalid, let error = account.error else { return false }
    return error.code == "account_name_taken" || (error.code == "field_required" && error.params["field"] == "name")
  }

  /// Whether an account cannot be created because the document's directory for it was written on another operating
  /// system, which no reason of the daemon's says better.
  public static func hasForeignDirectoryProblem(_ account: ControlOutput.InspectedAccount) -> Bool {
    account.status == .invalid && account.foreignDirectory && !hasNameProblem(account)
  }

  /// The choices an account's status allows, in the order the review lists them; none for an account that exists
  /// already. A directory in use or a directory the form would refuse can be put right with another directory; an
  /// account whose name is the problem, or of a status this build does not know, can only be left out.
  public static func choices(for account: ControlOutput.InspectedAccount) -> [AccountRow.Choice] {
    switch account.status {
    case .new: [.create, .leaveOut]
    case .existing: []
    case .directoryInUse, .invalid: hasNameProblem(account) ? [.leaveOut] : [.directory, .leaveOut]
    case .unrecognized: [.leaveOut]
    }
  }

  public func isImported(agent: String) -> Bool { !leftOutAgents.contains(agent) }

  public mutating func setImported(agent: String, _ imported: Bool) {
    if imported { leftOutAgents.remove(agent) } else { leftOutAgents.insert(agent) }
  }

  /// Whether any account that would be created, of an agent that is imported, has a typed directory the daemon would
  /// refuse.
  public func hasAccountProblem(windows: Bool) -> Bool {
    guard let accounts = inspection.accounts else { return false }
    return accounts.agents.indices.contains { agent in
      isImported(agent: accounts.agents[agent].agent)
        && self.accounts[agent].contains { $0.choice == .directory && Self.problem($0.typed, windows: windows) != nil }
    }
  }

  /// Whether the accounts part has something that needs attention: an account that cannot be created as proposed, of an
  /// agent that is imported.
  public var accountsNeedAttention: Bool {
    guard let accounts = inspection.accounts else { return false }
    return accounts.agents.contains { agent in
      isImported(agent: agent.agent)
        && agent.accounts.contains { $0.status == .directoryInUse || $0.status == .invalid }
    }
  }

  /// An account's agent and name as the daemon compares names: trimmed and without regard to case.
  private static func key(_ agent: String, _ name: String) -> String {
    "\(agent):\(name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())"
  }

  /// The account references of a workspace or project that fall back to a default account. While the accounts are
  /// imported a reference binds to an account the import creates, by whichever choice it is created, so only a
  /// reference to an account left out (or of an agent left out) still falls back; otherwise the references stand as the
  /// daemon reported them.
  public func effectiveFallbacks(_ fallbacks: [ControlOutput.AccountFallback]) -> [ControlOutput.AccountFallback] {
    guard importedParts.contains(.accounts), let accounts = inspection.accounts else { return fallbacks }
    var bound = Set<String>()
    for (agentIndex, agent) in accounts.agents.enumerated() {
      for (index, account) in agent.accounts.enumerated() {
        let row = self.accounts[agentIndex][index]
        if account.status == .existing
          || (isImported(agent: agent.agent) && row.choice != .leaveOut && !Self.hasNameProblem(account))
        {
          bound.insert(Self.key(agent.agent, account.name))
        }
      }
    }
    return fallbacks.filter { !bound.contains(Self.key($0.agent, $0.name)) }
  }

  /// Whether the workspaces part has something that needs attention: a project found nowhere, or a reference that falls
  /// back to a default account.
  public var workspacesNeedAttention: Bool {
    inspection.workspaces.contains { workspace in
      !effectiveFallbacks(workspace.accountFallbacks).isEmpty
        || workspace.projects.contains { $0.default == nil || !effectiveFallbacks($0.accountFallbacks).isEmpty }
    }
  }

  /// The agents of the document's accounts that are imported: the ones that have a card (the agents it gives accounts
  /// or default-account changes, then the ones it adds) that the user has not unchecked.
  public var importedAgents: [String] {
    guard let accounts = inspection.accounts else { return [] }
    let listed = accounts.agents.map(\.agent)
    let cards = listed + accounts.agentsToAdd.filter { !listed.contains($0) }
    return cards.filter(isImported(agent:))
  }

  // MARK: A fresh inspection

  /// The review after a fresh inspection of the same document: a row whose choice the status still allows is kept, any
  /// other goes back to where a review opens on, and the choices of what is imported stay.
  public mutating func reinspected(_ fresh: Inspection) {
    inspection = fresh
    var opened = Self.initialAccounts(fresh.accounts)
    for agent in opened.indices {
      for index in opened[agent].indices {
        guard let kept = accounts[safe: agent]?[safe: index],
          let account = fresh.accounts?.agents[agent].accounts[index]
        else { continue }
        let allowed =
          account.status == .existing ? kept.choice == .create : Self.choices(for: account).contains(kept.choice)
        if allowed { opened[agent][index] = kept }
      }
    }
    accounts = opened
    followOffers()
  }

  // MARK: The request

  /// The resolutions to send: one per project that is placed, none for a project left out.
  public var resolutions: [ControlInput.ProjectResolution] {
    projects.enumerated().flatMap { workspace, rows in
      rows.enumerated().compactMap { project, row -> ControlInput.ProjectResolution? in
        let choice: ControlInput.DirectoryChoice
        switch row.placement {
        case .skip: return nil
        case .directory: choice = .directory(.init(path: row.typed))
        case .exportedPath: choice = .exportedPath
        case .defaultCloneDir: choice = .defaultCloneDir
        case .clone: choice = .clone
        }
        return ControlInput.ProjectResolution(workspace: workspace, project: project, choice: choice)
      }
    }
  }

  /// The resolutions to send: one per account of an imported agent that the user moved to another directory or left
  /// out; an account created as proposed, one that exists already and any of an agent left out has none.
  public var accountResolutions: [ControlInput.AccountResolution] {
    guard let accounts = inspection.accounts else { return [] }
    return accounts.agents.enumerated().flatMap { agentIndex, agent in
      agent.accounts.enumerated().compactMap { index, account -> ControlInput.AccountResolution? in
        let row = self.accounts[agentIndex][index]
        guard isImported(agent: agent.agent), account.status != .existing, row.choice != .create else { return nil }
        return row.choice == .leaveOut
          ? ControlInput.AccountResolution(agent: agent.agent, account: index, leaveOut: true)
          : ControlInput.AccountResolution(agent: agent.agent, account: index, directory: row.typed)
      }
    }
  }

  /// The request that applies `document` for the choices made, named `importId` in its progress events.
  public func request(document: JSONValue, importId: String) -> ControlInput.RequestBody.ImportConfiguration {
    let parts = importedParts
    let sections = importedSections
    var request = ControlInput.RequestBody.ImportConfiguration(document: document)
    request.importId = .value(importId)
    request.resolutions = parts.contains(.workspaces) ? resolutions : []
    request.applySettings = sections
    // The versions the preview read: a setting changed elsewhere since refuses the import as a conflict.
    request.settingsVersions = inspection.settingsVersions
    // Absent means true, so only a refusal is spelled out.
    if carriedParts.contains(.workspaces) && !parts.contains(.workspaces) { request.applyWorkspaces = false }
    if sections.contains(.git) && !useCloneDir { request.applyCloneDir = false }
    if parts.contains(.accounts), inspection.accounts != nil {
      request.applyAccounts = true
      request.applyAgents = .value(importedAgents)
      request.accountResolutions = accountResolutions
    }
    if parts.contains(.connectors) { request.applyConnectors = true }
    return request
  }
}

extension Array {
  fileprivate subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
