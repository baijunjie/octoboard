import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func event(_ fields: F.Fields) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.frame(fields).utf8))
}

/// A package of the library as the daemon lists it.
private func extensionPackageFields(
  _ id: String, kind: String = "skill", origin: String = "import", name: String? = nil, enabled: Bool = true,
  skills: [F.Fields]? = nil, marketplace: String? = nil, marketplaceName: String? = nil, current: String = "v1",
  extra: F.Fields = [:]
) -> F.Fields {
  var fields: F.Fields = [
    "id": id, "kind": kind, "origin": origin, "name": name ?? id,
    "skills": skills ?? [["name": name ?? id, "dir": ""]], "auto_update": false, "enabled": enabled,
    "created_at": 0, "current_version": current,
    "versions": [["id": current, "path": "/v/\(current)", "installed_at": 0] as F.Fields],
  ]
  if let marketplace { fields["marketplace"] = marketplace }
  if let marketplaceName { fields["marketplace_name"] = marketplaceName }
  return fields.merging(extra) { _, new in new }
}

private func extensionPackages(_ fields: [F.Fields]) throws -> [ControlOutput.ExtensionPackage] {
  guard case .extensionList(let list) = try event(["type": "extension_list", "extensions": fields]) else {
    throw CancellationError()
  }
  return list.extensions
}

private func package(_ id: String, kind: String = "skill", origin: String = "import", extra: F.Fields = [:]) throws
  -> ControlOutput.ExtensionPackage
{
  try extensionPackages([extensionPackageFields(id, kind: kind, origin: origin, extra: extra)])[0]
}

/// Words every message as its key and arguments, so a line's structure shows.
private let words = RequestSentence.Words(
  shared: { key, arguments in "\(key)[\(arguments.map { "\($0)" }.joined(separator: "|"))]" },
  app: { key, arguments in "app:\(key)" })

struct ExtensionModelTests {
  @Test func onlyAPackageOfAMarketplaceStillAddedIsUpdatable() throws {
    #expect(ExtensionModel.updatable(try package("a", origin: "marketplace", extra: ["marketplace": "m"])))
    #expect(!ExtensionModel.updatable(try package("b", origin: "marketplace")))
    #expect(!ExtensionModel.updatable(try package("c", origin: "built_in")))
  }

  @Test func theMenuLeavesOutVersionsOfAnImportAndDeleteOfABuiltInAndUpdatesOnlyInVersions() throws {
    #expect(ExtensionModel.actions(try package("a", origin: "import")) == [.rules, .delete])
    #expect(ExtensionModel.actions(try package("b", origin: "built_in")) == [.rules, .versions])
    #expect(
      ExtensionModel.actions(try package("c", origin: "marketplace", extra: ["marketplace": "m"]))
        == [.rules, .versions, .delete])
    #expect(ExtensionModel.actions(try package("d", origin: "marketplace")) == [.rules, .versions, .delete])
  }

  @Test func aSearchFindsEveryWordAnywhereWithoutRegardToCase() {
    #expect(ExtensionModel.textMatches("", "x"))
    #expect(ExtensionModel.textMatches("  ", nil))
    #expect(ExtensionModel.textMatches("PDF form", "Fill forms", "Reads a pdf"))
    #expect(!ExtensionModel.textMatches("pdf docx", "Reads a pdf"))
  }

  @Test func theSkillsTabListsEverySkillGroupedByOriginAndThePluginsTabThePlugins() throws {
    let packages = try extensionPackages([
      extensionPackageFields("m1", origin: "marketplace", name: "Alpha"),
      extensionPackageFields(
        "p1", kind: "plugin", origin: "built_in", name: "Tools",
        skills: [
          ["name": "lint", "dir": "skills/lint"], ["name": "fmt", "dir": "skills/fmt", "description": "Format"],
        ]),
      extensionPackageFields("i1", origin: "import", name: "Beta"),
      extensionPackageFields("u1", origin: "unheard_of", name: "Gamma"),
    ])
    let skills = ExtensionModel.installed(.skills, packages: packages, query: "")
    #expect(skills.map(\.group) == [.builtIn, .imported, .marketplace])
    #expect(skills[0].rows.map(\.id) == ["p1:skills/lint", "p1:skills/fmt"])
    #expect(skills[0].rows.allSatisfy { $0.pluginSkill != nil })
    #expect(skills[2].rows.map(\.name) == ["Alpha", "Gamma"])
    #expect(skills[1].rows[0].pluginSkill == nil)
    #expect(
      ExtensionModel.installed(.skills, packages: packages, query: "format").flatMap(\.rows).map(\.name) == ["fmt"])
    let plugins = ExtensionModel.installed(.plugins, packages: packages, query: "")
    #expect(plugins.map(\.group) == [.builtIn] && plugins[0].rows.map(\.name) == ["Tools"])
  }

  @Test func aPluginsSkillAndServerAreOffWhileThePluginIs() throws {
    let on = try package("p", kind: "plugin", extra: ["disabled_skills": ["a"], "disabled_servers": ["s"]])
    #expect(!ExtensionModel.skillEnabled(on, "a") && ExtensionModel.skillEnabled(on, "b"))
    #expect(!ExtensionModel.serverEnabled(on, "s") && ExtensionModel.serverEnabled(on, "t"))
    let off = try package("q", kind: "plugin", extra: ["enabled": false])
    #expect(!ExtensionModel.skillEnabled(off, "b") && !ExtensionModel.serverEnabled(off, "t"))
    let row = ExtensionModel.InstalledRow(
      package: on, pluginSkill: .init(name: "a", dir: "a"), name: "a", description: nil)
    #expect(ExtensionModel.showsDisabled(row))
  }

  @Test func theOriginNamesTheMarketplaceOrSaysItIsGone() throws {
    let from = try extensionPackages([
      extensionPackageFields("a", origin: "marketplace", marketplace: "m", marketplaceName: "Official")
    ])[0]
    #expect(ExtensionModel.origin(from, words) == "settings.extensions.origin.marketplace[Official]")
    #expect(
      ExtensionModel.origin(try package("b", origin: "marketplace"), words)
        == "settings.extensions.origin.marketplaceGone[]")
    #expect(
      ExtensionModel.origin(try package("c", origin: "built_in"), words) == "settings.extensions.origin.builtIn[]")
  }

  @Test func aRuleReadsAsSessionsWorkspaceAndAgents() throws {
    let workspaces = try JSONDecoder().decode(
      [ControlOutput.Workspace].self,
      from: try JSONSerialization.data(withJSONObject: [
        F.workspace(id: "c1", name: "Work"), F.workspace(id: "c2", name: "Home"),
      ]))
    let byID = Dictionary(uniqueKeysWithValues: workspaces.map { ($0.id, $0) })
    let agent: (String) -> String = { $0.uppercased() }
    let every = ControlOutput.ExtensionRule(sessionKinds: .both)
    #expect(
      ExtensionModel.ruleLine(every, workspaces: byID, words: words, agentName: agent)
        == "settings.extensions.rule.sessions.both[] · settings.extensions.rule.workspace.every[] · "
        + "settings.extensions.rule.agents.every[]")
    let chosen = ControlOutput.ExtensionRule(
      workspaceIds: ["c2", "c1"], sessionKinds: .project, agents: ["claude", "codex"])
    #expect(
      ExtensionModel.ruleLine(chosen, workspaces: byID, words: words, agentName: agent)
        == "settings.extensions.rule.sessions.project[] · Homesettings.extensions.rule.separator[]Work · "
        + "CLAUDEsettings.extensions.rule.separator[]CODEX")
    // The workspaces that are gone are named once, after those still held.
    let gone = ControlOutput.ExtensionRule(workspaceIds: ["c9", "c1", "c8"], sessionKinds: .hub, agents: [])
    #expect(
      ExtensionModel.ruleLine(gone, workspaces: byID, words: words, agentName: agent)
        == "settings.extensions.rule.sessions.hub[] · Worksettings.extensions.rule.separator[]"
        + "settings.extensions.rule.workspace.gone[] · settings.extensions.rule.agents.none[]")
  }

  @Test func aPluginsFilesAreInSectionsAndASkillsOwnDialogListsItsFolderAlone() throws {
    let plugin = try extensionPackages([
      extensionPackageFields(
        "p", kind: "plugin",
        skills: [["name": "lint", "dir": "skills/lint"], ["name": "root", "dir": ""]])
    ])[0]
    let paths = ["plugin.json", "skills/lint/SKILL.md", "skills/lint/a.txt", "README.md"]
    let groups = ExtensionModel.fileGroups(plugin, paths: paths)
    #expect(groups.map(\.headed) == [true, true])
    #expect(groups[0].skill == nil && groups[0].entries.map(\.path) == ["plugin.json", "README.md"])
    #expect(groups[1].skill?.name == "lint" && groups[1].entries.map(\.label) == ["SKILL.md", "a.txt"])
    #expect(ExtensionModel.openingFile(groups, scoped: false) == "plugin.json")
    let scoped = ExtensionModel.fileGroups(plugin, paths: paths, scopedTo: .init(name: "lint", dir: "skills/lint"))
    #expect(scoped.count == 1 && !scoped[0].headed)
    #expect(ExtensionModel.openingFile(scoped, scoped: true) == "skills/lint/SKILL.md")
    let skill = ExtensionModel.fileGroups(try package("s"), paths: ["b", "a"])
    #expect(skill.count == 1 && !skill[0].headed && skill[0].entries.map(\.label) == ["b", "a"])
  }

  @Test func aMarketplacesRowCountsThePluginsNotInstalled() throws {
    guard
      case .extensionMarketplaceList(let list) = try event([
        "type": "extension_marketplace_list",
        "marketplaces": [
          ["id": "m", "name": "M", "format": "claude", "source": "o/r", "refreshed_at": 1, "created_at": 0] as F.Fields
        ],
      ])
    else { throw CancellationError() }
    let marketplace = list.marketplaces[0]
    let installed = try extensionPackages([
      extensionPackageFields("x", kind: "plugin", origin: "marketplace", name: "one", marketplace: "m")
    ])
    let plugins = [
      ControlOutput.MarketplacePlugin(name: "one", installable: true),
      ControlOutput.MarketplacePlugin(name: "two", installable: true, extension: "y"),
      ControlOutput.MarketplacePlugin(name: "three", installable: false),
    ]
    #expect(ExtensionModel.pluginInstalled(installed, marketplace: marketplace, plugin: plugins[0]))
    #expect(!ExtensionModel.pluginInstalled(installed, marketplace: marketplace, plugin: plugins[1]))
    let summary = { (catalogue: MarketplaceCatalogue, packages: [ControlOutput.ExtensionPackage]) in
      ExtensionModel.catalogueSummary(catalogue, packages: packages, marketplace: marketplace)
    }
    #expect(summary(MarketplaceCatalogue(), installed) == nil)
    #expect(summary(MarketplaceCatalogue(plugins: plugins), installed) == .notInstalled(2))
    #expect(summary(MarketplaceCatalogue(plugins: [plugins[0]]), installed) == .allInstalled)
    #expect(summary(MarketplaceCatalogue(plugins: []), installed) == .offersNone)
    #expect(summary(MarketplaceCatalogue(failure: DaemonError(code: "x", message: "")), installed) == .failed)
    // A read lost with the connection, with no refusal, fails too, rather than reading as still loading.
    var lost = MarketplaceCatalogue()
    lost.lost = true
    #expect(summary(lost, installed) == .failed)
  }
}

struct ExtensionSupportTests {
  private func provider(
    _ id: String, skills: String, servers: String, plugins: String, overrides: Bool = false, format: Bool = false
  ) throws -> ControlOutput.ProviderInfo {
    var fields = F.provider(id: id, label: id)
    var capabilities = fields["capabilities"] as? F.Fields ?? [:]
    capabilities["extensions"] =
      [
        "skills": skills, "plugin_mcp_servers": servers, "plugin_agents": "unsupported",
        "plugin_commands": "unsupported", "plugins": plugins,
      ] as F.Fields
    capabilities["overrides_account_mcp_servers"] = overrides
    fields["capabilities"] = capabilities
    fields["marketplace_format"] = format
    return try JSONDecoder().decode(
      ControlOutput.ProviderInfo.self, from: try JSONSerialization.data(withJSONObject: fields))
  }

  @Test func theSupportTableListsTheAgentsSettingsListsInItsOrderWithWhatEachDeclares() throws {
    let providers = [
      try provider("claude", skills: "native", servers: "native", plugins: "native", format: true),
      try provider("codex", skills: "fallback", servers: "unsupported", plugins: "unsupported", overrides: true),
    ]
    let rows = ExtensionModel.supportRows(added: ["codex", "claude", "gone"], providers: providers)
    #expect(rows.map(\.agent) == ["codex", "claude"])
    #expect(rows[0].skills == .fallback && rows[0].mcpServers == .unsupported && rows[0].plugins == .unsupported)
    #expect(rows[0].overridesAccount && !rows[1].overridesAccount)
    #expect(rows[1].skills == .native && rows[1].mcpServers == .native && rows[1].plugins == .native)
    // Before the daemon decides the list, every served agent is listed.
    #expect(ExtensionModel.supportRows(added: nil, providers: providers).map(\.agent) == ["claude", "codex"])
    #expect(ExtensionModel.marketplaceFormats(providers) == ["claude"])
    #expect(ExtensionModel.deliveryKey(.native) == "settings.extensions.support.native")
    #expect(ExtensionModel.deliveryKey(.fallback) == "settings.extensions.support.fallback")
    #expect(ExtensionModel.deliveryKey(.unrecognized("hybrid")) == "settings.extensions.support.unsupported")
  }

  @Test func aSkillOnAStandalonePackageIsDisabledWithItsPackageAndAKindThisBuildDoesNotKnowIsWordedAsASkill() throws {
    let off = try package("a", extra: ["enabled": false])
    let row = ExtensionModel.InstalledRow(
      package: off, pluginSkill: nil, name: "a", description: nil)
    #expect(ExtensionModel.showsDisabled(row))
    #expect(
      !ExtensionModel.showsDisabled(.init(package: try package("b"), pluginSkill: nil, name: "b", description: nil)))
    #expect(ExtensionModel.wordedKind(.unrecognized("bundle")) == "skill")
    #expect(ExtensionModel.wordedKind(.connector) == "connector")
    #expect(ExtensionModel.kindKey(.unrecognized("bundle")) == nil)
    #expect(ExtensionModel.actions(try package("c", origin: "future")) == [.rules, .versions, .delete])
  }

  @Test func aPluginOfACatalogueIsInstalledWhereTheLibraryNamesItsPackage() throws {
    guard
      case .extensionMarketplaceList(let list) = try event(
        ["type": "extension_marketplace_list", "marketplaces": [marketplaceFields()]])
    else { throw CancellationError() }
    let marketplace = list.marketplaces[0]
    let installed = try extensionPackages([
      extensionPackageFields("kept", kind: "plugin", origin: "import", name: "other")
    ])
    let named = ControlOutput.MarketplacePlugin(name: "renamed", installable: true, extension: "kept")
    #expect(ExtensionModel.pluginInstalled(installed, marketplace: marketplace, plugin: named))
    #expect(
      !ExtensionModel.pluginInstalled(
        installed, marketplace: marketplace, plugin: .init(name: "other", installable: true)))
  }
}

@MainActor
struct ExtensionLibraryTests {
  private func client() -> DeviceClient {
    DeviceClient(id: "d", name: "D", link: ScriptedLink(deviceID: "d"), errors: ErrorCenter())
  }

  @Test func theListingFollowsBroadcastsAndNotReplies() throws {
    let library = ExtensionLibrary()
    library.take(
      try event(["type": "extension_list", "id": "r1", "extensions": [extensionPackageFields("a")]]), client: nil)
    #expect(library.packages.isEmpty && library.packagesStatus == .loading)
    library.take(try event(["type": "extension_list", "extensions": [extensionPackageFields("a")]]), client: nil)
    #expect(library.packages.map(\.id) == ["a"] && library.packagesStatus == .ready)
  }

  @Test func rulesAreKeptByTheirBroadcasts() throws {
    let library = ExtensionLibrary()
    library.take(
      try event([
        "type": "extension_rules", "extension": "a", "rules": [["session_kinds": "hub"]], "revision": 2,
        "max_rules": 8,
      ]), client: nil)
    #expect(library.rules["a"]?.map(\.sessionKinds) == [.hub])
  }

  @Test func theEndOfASignInDropsTheWaitingRunTheListingStillHolds() throws {
    let library = ExtensionLibrary()
    let connector = extensionPackageFields(
      "c", kind: "connector", origin: "created",
      extra: ["connector_sign_in": ["state": "signed_out", "waiting_run": 3] as F.Fields])
    library.take(try event(["type": "extension_list", "extensions": [connector]]), client: nil)
    library.take(
      try event(["type": "connector_sign_in_ended", "extension": "c", "run": 2, "outcome": "cancelled"]), client: nil)
    #expect(library.packages[0].connectorSignIn?.waitingRun == 3)
    library.take(
      try event(["type": "connector_sign_in_ended", "extension": "c", "run": 3, "outcome": "cancelled"]), client: nil)
    #expect(library.packages[0].connectorSignIn?.waitingRun == nil)
  }

  @Test func theEndOfAPluginServersSignInDropsOnlyThatServersWaitingRun() throws {
    let library = ExtensionLibrary()
    let waiting = ["state": "signed_out", "waiting_run": 5] as F.Fields
    let plugin = extensionPackageFields(
      "p", kind: "plugin", skills: [],
      extra: [
        "servers": ["a", "b"],
        "plugin_servers": [
          ["name": "a", "revision": 0, "oauth": F.Fields(), "sign_in": waiting] as F.Fields,
          ["name": "b", "revision": 0, "oauth": F.Fields(), "sign_in": waiting] as F.Fields,
        ],
      ])
    library.take(try event(["type": "extension_list", "extensions": [plugin]]), client: nil)
    library.take(
      try event(["type": "connector_sign_in_ended", "extension": "p", "server": "b", "run": 5, "outcome": "cancelled"]),
      client: nil)
    #expect(library.packages[0].pluginServers?.map(\.signIn?.waitingRun) == [5, nil])
  }

  @Test func anUpdateNotConnectedThrowsAndReleasesThePackage() async throws {
    let library = ExtensionLibrary()
    let pkg = try package("a", origin: "marketplace", extra: ["marketplace": "m"])
    await #expect(throws: RequestError.self) { try await library.update(pkg, client: client()) }
    #expect(library.updating.isEmpty)
  }
}

@MainActor
struct RulesEditTests {
  private let held = PackageRulesModel.State.ready(
    rules: [
      ControlOutput.ExtensionRule(sessionKinds: .both),
      ControlOutput.ExtensionRule(workspaceIds: ["c1", "c2"], sessionKinds: .hub, agents: ["claude"]),
    ], revision: 4, maxRules: 3)

  @Test func theDraftsFollowTheRulesUntilTheFirstEdit() {
    var edit = RulesEdit()
    #expect(edit.drafts(held).map(\.agents) == [.every, .chosen])
    #expect(edit.drafts(held).map(\.workspaces) == [.every, .chosen])
    #expect(edit.drafts(held)[1].chosenWorkspaces == ["c1", "c2"])
    #expect(edit.drafts(.loading).isEmpty)
    edit.add(held: .loading)
    #expect(edit.edited == nil)
    edit.change(1, held: held) { $0.kinds = .project }
    #expect(edit.edited?.revision == 4 && edit.drafts(held)[1].kinds == .project)
    let later = PackageRulesModel.State.ready(rules: [], revision: 5, maxRules: 3)
    #expect(edit.drafts(later).count == 2)
  }

  @Test func aChangeElsewhereHoldsSaveUntilReload() {
    var edit = RulesEdit()
    edit.remove(0, held: held)
    let later = PackageRulesModel.State.ready(rules: [], revision: 5, maxRules: 3)
    #expect(edit.changedElsewhere(later, saving: false))
    #expect(!edit.changedElsewhere(later, saving: true))
    #expect(edit.save(extension: "x", held: later) == nil)
    edit.reload()
    #expect(edit.drafts(later).isEmpty && edit.save(extension: "x", held: later) != nil)
    edit.refused = true
    #expect(edit.changedElsewhere(held, saving: true))
  }

  @Test func saveNamesTheRevisionTheEditsStartedFromAndHoldsARuleWithoutAgents() throws {
    var edit = RulesEdit()
    edit.add(held: held)
    #expect(!edit.canAdd(held))
    let drafts = edit.drafts(held)
    #expect(drafts.map(\.id) == [0, 1, 2] && drafts[2].kinds == .both && drafts[2].workspaces == .every)
    edit.change(2, held: held) { $0.agents = .chosen }
    #expect(edit.save(extension: "x", held: held) == nil)
    edit.change(2, held: held) { $0.chosen = ["codex"] }
    guard case .setExtensionRules(let body)? = edit.save(extension: "x", held: held) else {
      Issue.record("no save")
      return
    }
    #expect(body.baseRevision == 4 && body.extension == "x")
    #expect(body.rules.map(\.agents) == [nil, ["claude"], ["codex"]])
    #expect(body.rules[0].workspaceIds == nil)
    #expect(body.rules[1].workspaceIds == ["c1", "c2"] && body.rules[1].sessionKinds == .hub)
  }

  @Test func everyRuleRemovedSavesNoRulesAndRulesNotKnownAreNeverReplaced() {
    var edit = RulesEdit()
    edit.remove(0, held: held)
    edit.remove(1, held: held)
    guard case .setExtensionRules(let body)? = edit.save(extension: "x", held: held) else {
      Issue.record("no save")
      return
    }
    #expect(body.rules.isEmpty && body.baseRevision == 4)
    #expect(RulesEdit().save(extension: "x", held: .failed(nil)) == nil)
    #expect(RulesEdit().save(extension: "x", held: .loading) == nil)
  }

  @Test func aRuleNamingAGoneWorkspaceKeepsItUntilChangedAndNoAgentsHoldsSaveUntilOneIsChosen() throws {
    let rules = [
      ControlOutput.ExtensionRule(workspaceIds: ["gone"], sessionKinds: .both),
      ControlOutput.ExtensionRule(sessionKinds: .both, agents: []),
    ]
    let state = PackageRulesModel.State.ready(rules: rules, revision: 1, maxRules: 3)
    var edit = RulesEdit()
    #expect(edit.drafts(state).map(\.lacksAgents) == [false, true])
    edit.change(0, held: state) { $0.kinds = .project }
    #expect(edit.save(extension: "x", held: state) == nil)
    edit.change(1, held: state) { $0.chosen = ["claude"] }
    guard case .setExtensionRules(let body)? = edit.save(extension: "x", held: state) else {
      Issue.record("no save")
      return
    }
    #expect(body.rules[0].workspaceIds == ["gone"] && body.rules[0].sessionKinds == .project)
    #expect(body.rules[0].agents == nil && body.rules[1].agents == ["claude"])
  }

  @Test func addRuleIsOfferedBelowTheDaemonsLimitAndAddsARuleOfEveryWorkspaceAndAgent() {
    var edit = RulesEdit()
    #expect(edit.canAdd(held))
    #expect(!edit.canAdd(.loading) && !edit.canAdd(.failed(nil)))
    edit.add(held: held)
    let added = edit.drafts(held)[2]
    #expect(added.workspaces == .every && added.chosenWorkspaces.isEmpty)
    #expect(added.kinds == .both && added.agents == .every && added.chosen.isEmpty)
  }

  @Test func chosenWorkspacesWithNoneTickedHoldSaveAndEveryWorkspaceKeepsTheChoice() throws {
    var edit = RulesEdit()
    edit.change(1, held: held) { $0.chosenWorkspaces = [] }
    #expect(edit.drafts(held)[1].lacksWorkspaces)
    #expect(edit.save(extension: "x", held: held) == nil)
    edit.change(1, held: held) { $0.workspaces = .every }
    #expect(!edit.drafts(held)[1].lacksWorkspaces)
    guard case .setExtensionRules(let body)? = edit.save(extension: "x", held: held) else {
      Issue.record("no save")
      return
    }
    #expect(body.rules[1].workspaceIds == nil)
    edit.change(1, held: held) {
      $0.chosenWorkspaces = ["c1"]
      $0.workspaces = .every
      $0.workspaces = .chosen
    }
    #expect(edit.drafts(held)[1].chosenWorkspaces == ["c1"])
  }

  @Test func theWorkspacesThatAreGoneAreOneChoiceShownTickedUntilUnticked() throws {
    let workspaces = try JSONDecoder().decode(
      [ControlOutput.Workspace].self,
      from: try JSONSerialization.data(withJSONObject: [
        F.workspace(id: "c1", name: "Work"), F.workspace(id: "c2", name: "Home"),
      ]))
    var draft = RuleDraft(id: 0, workspaces: .chosen, chosenWorkspaces: ["g1", "c2", "g2"])
    let choices = RulesEdit.workspaceChoices(held: workspaces, draft: draft)
    #expect(choices.map(\.ids) == [["c1"], ["c2"], ["g1", "g2"]])
    #expect(choices.map(\.name) == ["Work", "Home", nil])
    draft.toggleWorkspaces(["g1", "g2"])
    #expect(draft.chosenWorkspaces == ["c2"])
    #expect(RulesEdit.workspaceChoices(held: workspaces, draft: draft).map(\.ids) == [["c1"], ["c2"]])
    draft.toggleWorkspaces(["c1"])
    draft.toggleWorkspaces(["c2"])
    #expect(draft.chosenWorkspaces == ["c1"])
  }

  @Test func switchingToEveryAgentKeepsTheChoice() {
    var edit = RulesEdit()
    edit.change(1, held: held) { $0.agents = .every }
    #expect(edit.drafts(held)[1].chosen == ["claude"])
    #expect(RulesEdit.agentChoices(listed: ["codex"], draft: edit.drafts(held)[1]) == ["codex", "claude"])
  }

  @Test func onlyTheChangedRulesRefusalKeepsTheEdits() {
    #expect(RulesEdit.isChangedElsewhere(.daemon(DaemonError(code: "extension_rules_changed", message: ""))))
    #expect(!RulesEdit.isChangedElsewhere(.daemon(DaemonError(code: "extension_not_found", message: ""))))
    #expect(!RulesEdit.isChangedElsewhere(.connectionLost))
  }

  @Test func theRulesModelTakesOnlyItsPackagesBroadcasts() throws {
    let model = PackageRulesModel(extension: "a")
    let rules: (String, String?) throws -> ControlOutput.Event = { id, request in
      var fields: F.Fields = [
        "type": "extension_rules", "extension": id, "rules": [F.Fields](), "revision": 7, "max_rules": 2,
      ]
      if let request { fields["id"] = request }
      return try event(fields)
    }
    model.take(try rules("b", nil), client: nil)
    model.take(try rules("a", "r1"), client: nil)
    #expect(model.state == .loading)
    model.take(try rules("a", nil), client: nil)
    #expect(model.state == .ready(rules: [], revision: 7, maxRules: 2))
  }
}

/// A client connected to a scripted daemon of `version` that answers each request with `answer`, after the snapshot
/// every connection starts with.
@MainActor
func connectedDaemon(
  version: String = "0.1.0", answer: @escaping @Sendable (ControlInput.Request, ScriptedConnection) -> Void
) async -> (DeviceClient, ScriptedLink) {
  let link = ScriptedLink(deviceID: "d", version: version) { connection in
    connection.deliver(F.snapshot())
    connection.setOnSend { request, connection in
      if request.body == .ping { connection.deliver(F.ack(id: nil)) } else { answer(request, connection) }
    }
  }
  let client = DeviceClient(id: "d", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
  client.start()
  await eventually { client.state == .connected }
  return (client, link)
}

private func marketplaceFields(refreshedAt: Int = 1) -> F.Fields {
  ["id": "m", "name": "M", "format": "claude", "source": "o/r", "refreshed_at": refreshedAt, "created_at": 0]
}

private func frameEvent(_ frame: String) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
}

/// How many requests of `tag` the connection was sent.
private func sentCount(_ link: ScriptedLink, _ tag: String) -> Int {
  link.current?.sent.filter { $0.body.tag == tag }.count ?? 0
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ExtensionLibraryDaemonTests {
  @Test(arguments: [
    ("v2", ExtensionLibrary.UpdateOutcome.updated(version: "2.0")), ("v1", ExtensionLibrary.UpdateOutcome.current),
  ])
  func anUpdateReadsTheMarketplaceAgainThenInstallsAndSaysWhetherANewerVersionCame(
    now: String, outcome: ExtensionLibrary.UpdateOutcome
  ) async throws {
    let (client, link) = await connectedDaemon { request, connection in
      guard let id = request.id else { return }
      switch request.body {
      case .refreshExtensionMarketplace:
        connection.deliver(
          F.frame(["type": "extension_marketplace_refreshed", "id": id, "marketplace": marketplaceFields()]))
      case .installExtensionUpdate:
        connection.deliver(
          F.frame([
            "type": "extension_installed", "id": id,
            "extension": extensionPackageFields(
              "a", origin: "marketplace", marketplace: "m", current: now, extra: ["version": "2.0"]),
          ]))
      default: break
      }
    }
    let library = ExtensionLibrary()
    let held = try package("a", origin: "marketplace", extra: ["marketplace": "m"])
    #expect(try await library.update(held, client: client) == outcome)
    #expect(library.updating.isEmpty)
    #expect(
      link.current?.sent.map(\.body.tag) == ["refresh_extension_marketplace", "install_extension_update"])
    client.stop()
  }

  @Test func updateAllInstallsOnlyWhatTheCheckOffersAndNamesEachInstallThatFailed() async throws {
    let (client, link) = await connectedDaemon { request, connection in
      guard let id = request.id else { return }
      switch request.body {
      case .checkExtensionUpdates:
        connection.deliver(
          F.frame(["type": "extension_updates_checked", "id": id, "updates": [["extension": "a"], ["extension": "b"]]]))
      case .installExtensionUpdate(let install) where install.extension == "a":
        connection.deliver(
          F.frame([
            "type": "extension_installed", "id": id,
            "extension": extensionPackageFields("a", origin: "marketplace", marketplace: "m", current: "v2"),
          ]))
      case .installExtensionUpdate:
        connection.deliver(F.error(id: id, code: "extension_not_updatable", message: "no"))
      default: break
      }
    }
    let library = ExtensionLibrary()
    library.take(
      try event([
        "type": "extension_list",
        "extensions": ["a", "b", "c"].map {
          extensionPackageFields($0, origin: "marketplace", marketplace: "m")
        },
      ]), client: nil)
    let result = try #require(try await library.updateAll(client: client))
    #expect(result.updated == 1)
    #expect(result.failures.map(\.package.id) == ["b"])
    #expect(result.failures.first?.error == .daemon(DaemonError(code: "extension_not_updatable", message: "no")))
    #expect(sentCount(link, "install_extension_update") == 2)
    #expect(library.updating.isEmpty && !library.updatingAll)
    client.stop()
  }

  @Test func afterASnapshotTheLibraryIsListedAgainBecauseTheSnapshotCarriesNone() async throws {
    let (client, link) = await connectedDaemon { request, connection in
      guard let id = request.id else { return }
      switch request.body {
      case .listExtensions:
        connection.deliver(F.frame(["type": "extension_list", "id": id, "extensions": [extensionPackageFields("b")]]))
      case .listExtensionMarketplaces:
        connection.deliver(
          F.frame(["type": "extension_marketplace_list", "id": id, "marketplaces": [marketplaceFields()]]))
      default: break
      }
    }
    let library = ExtensionLibrary()
    library.take(try frameEvent(F.snapshot()), client: client)
    await eventually { library.packagesStatus == .ready && library.marketplacesStatus == .ready }
    #expect(library.packages.map(\.id) == ["b"] && library.marketplaces.map(\.id) == ["m"])
    #expect(sentCount(link, "list_extensions") == 1)
    client.stop()
  }

  @Test func theRulesOfEveryPackageAreAskedForAgainOnceAWorkspaceIsGone() async throws {
    let (client, _) = await connectedDaemon { request, connection in
      guard let id = request.id, case .getExtensionRules(let ask) = request.body else { return }
      // Deleting a workspace deletes the rules naming it without a broadcast: the second answer has none.
      let asked = connection.sent.filter { $0.body.tag == "get_extension_rules" }.count
      connection.deliver(
        F.frame([
          "type": "extension_rules", "id": id, "extension": ask.extension,
          "rules": asked == 1 ? [["session_kinds": "hub", "workspace_ids": ["c1"]] as F.Fields] : [F.Fields](),
          "revision": asked, "max_rules": 8,
        ]))
    }
    let library = ExtensionLibrary()
    library.take(try event(["type": "extension_list", "extensions": [extensionPackageFields("a")]]), client: client)
    await eventually { library.rules["a"]?.count == 1 }
    library.take(try frameEvent(F.workspaceDeleted("c1")), client: client)
    await eventually { library.rules["a"]?.isEmpty == true }
    client.stop()
  }

  @Test func aCatalogueIsReadOncePerRefreshAndAgainWhenItsMarketplaceIsRefreshed() async throws {
    let (client, link) = await connectedDaemon { request, connection in
      guard let id = request.id, case .listMarketplacePlugins = request.body else { return }
      let asked = connection.sent.filter { $0.body.tag == "list_marketplace_plugins" }.count
      connection.deliver(
        F.frame([
          "type": "marketplace_plugins_listed", "id": id, "marketplace": "m",
          "plugins": [["name": "plugin\(asked)", "installable": true] as F.Fields],
        ]))
    }
    let library = ExtensionLibrary()
    let listed = { (refreshedAt: Int) in
      try event(["type": "extension_marketplace_list", "marketplaces": [marketplaceFields(refreshedAt: refreshedAt)]])
    }
    library.take(try listed(1), client: client)
    await eventually { library.catalogue(library.marketplaces[0]).plugins?.map(\.name) == ["plugin1"] }
    // The same refresh heard again is not read again.
    library.take(try listed(1), client: client)
    library.take(try listed(2), client: client)
    await eventually { library.catalogue(library.marketplaces[0]).plugins?.map(\.name) == ["plugin2"] }
    #expect(sentCount(link, "list_marketplace_plugins") == 2)
    client.stop()
  }

  @Test func aCatalogueThatCannotBeReadFailsAndTryAgainReadsItAgain() async throws {
    let (client, _) = await connectedDaemon { request, connection in
      guard let id = request.id, case .listMarketplacePlugins = request.body else { return }
      if connection.sent.filter({ $0.body.tag == "list_marketplace_plugins" }).count == 1 {
        connection.deliver(F.error(id: id, code: "extension_marketplace_unreadable", message: "no"))
      } else {
        connection.deliver(
          F.frame([
            "type": "marketplace_plugins_listed", "id": id, "marketplace": "m",
            "plugins": [["name": "one", "installable": true] as F.Fields],
          ]))
      }
    }
    let library = ExtensionLibrary()
    library.take(
      try event(["type": "extension_marketplace_list", "marketplaces": [marketplaceFields()]]), client: client)
    let marketplace = try #require(library.marketplaces.first)
    await eventually { library.catalogue(marketplace).status == .failed }
    #expect(library.catalogue(marketplace).failure?.code == "extension_marketplace_unreadable")
    library.retryCatalogue(marketplace, client: client)
    await eventually { library.catalogue(marketplace).status == .ready }
    #expect(library.catalogue(marketplace).plugins?.map(\.name) == ["one"])
    client.stop()
  }

  @Test func aTestAsksTheDaemonForTheServerNamedAndHoldsItAsTestingUntilAnswered() async throws {
    // The daemon answers only when the test tells it to.
    let (client, link) = await connectedDaemon { _, _ in }
    let library = ExtensionLibrary()
    let key = LibraryServer.key("p", "docs")
    let first = Task { try await library.test("p", server: "docs", client: client) }
    await eventually { sentCount(link, "test_connector") == 1 }
    #expect(library.testing.contains(key))
    // A second test of the same server while one is out is not sent.
    #expect(try await library.test("p", server: "docs", client: client) == false)
    #expect(sentCount(link, "test_connector") == 1)
    let sent = try #require(link.current?.sent.last { $0.body.tag == "test_connector" })
    guard case .testConnector(let test) = sent.body else {
      Issue.record("no test sent")
      return
    }
    #expect(test.extension == "p" && test.server == "docs")
    link.current?.deliver(
      F.frame([
        "type": "connector_tested", "id": sent.id ?? "", "extension": "p", "server": "docs",
        "connection": ["result": "connected", "tools": 2, "at": 1] as F.Fields,
      ]))
    #expect(try await first.value)
    #expect(library.testing.isEmpty)
    client.stop()
  }

  /// A daemon whose answer to each listing after the first comes after a broadcast of the library, which overtakes it,
  /// for the listings numbered in `overtaken`.
  private func overtakingDaemon(_ overtaken: Set<Int>) async -> (DeviceClient, ScriptedLink) {
    await connectedDaemon { request, connection in
      guard let id = request.id, case .listExtensions = request.body else { return }
      let asked = connection.sent.filter { $0.body.tag == "list_extensions" }.count
      if overtaken.contains(asked) {
        connection.deliver(F.frame(["type": "extension_list", "extensions": [extensionPackageFields("b\(asked)")]]))
      }
      connection.deliver(
        F.frame(["type": "extension_list", "id": id, "extensions": [extensionPackageFields("r\(asked)")]]))
    }
  }

  @Test func aListingAskedForWhileOneIsOutWaitsForItAndOneABroadcastOvertookIsAskedAgainOnce() async throws {
    let (client, link) = await overtakingDaemon([2])
    let library = ExtensionLibrary()
    let following = Task { await library.follow(client) }
    await eventually { library.packages.map(\.id) == ["r1"] }
    async let first: Void = library.listPackages(client)
    async let second: Void = library.listPackages(client)
    _ = await (first, second)
    // The second listing waits for the first rather than going out beside it; the first answer, overtaken, is dropped
    // and asked again (r3), which, sent after the second was asked for, answers it too.
    #expect(library.packages.map(\.id) == ["r3"])
    #expect(sentCount(link, "list_extensions") == 3)
    following.cancel()
    client.stop()
  }

  @Test func aListingOvertakenTwiceIsNotAskedAgainAndTheBroadcastStands() async throws {
    let (client, link) = await overtakingDaemon([2, 3])
    let library = ExtensionLibrary()
    let following = Task { await library.follow(client) }
    await eventually { library.packages.map(\.id) == ["r1"] }
    await library.listPackages(client)
    #expect(sentCount(link, "list_extensions") == 3)
    #expect(library.packages.map(\.id) == ["b3"])
    following.cancel()
    client.stop()
  }

  @Test func aListingAskedForWhileOneIsOutGetsItsOwnAskAgainWhenTheAskAgainIsOvertakenToo() async throws {
    let (client, link) = await overtakingDaemon([2, 3])
    let library = ExtensionLibrary()
    let following = Task { await library.follow(client) }
    await eventually { library.packages.map(\.id) == ["r1"] }
    async let first: Void = library.listPackages(client)
    async let second: Void = library.listPackages(client)
    _ = await (first, second)
    // The first listing (2) is overtaken and asked again (3), which is the second's listing too and overtaken as well:
    // the second has an ask again of its own (4), rather than ending on the first's spent one.
    #expect(sentCount(link, "list_extensions") == 4)
    #expect(library.packages.map(\.id) == ["r4"])
    following.cancel()
    client.stop()
  }

  @Test func aListingAskedForWhileOneIsOutIsSentEvenWhenTheOneOutGetsAnUnexpectedReply() async throws {
    let (client, link) = await connectedDaemon { request, connection in
      guard let id = request.id, case .listExtensions = request.body else { return }
      let asked = connection.sent.filter { $0.body.tag == "list_extensions" }.count
      if asked == 2 {
        connection.deliver(F.ack(id: id))
      } else {
        connection.deliver(
          F.frame(["type": "extension_list", "id": id, "extensions": [extensionPackageFields("r\(asked)")]]))
      }
    }
    let library = ExtensionLibrary()
    let following = Task { await library.follow(client) }
    await eventually { library.packages.map(\.id) == ["r1"] }
    async let first: Void = library.listPackages(client)
    async let second: Void = library.listPackages(client)
    _ = await (first, second)
    #expect(sentCount(link, "list_extensions") == 3)
    #expect(library.packages.map(\.id) == ["r3"])
    following.cancel()
    client.stop()
  }

  @Test func aListingRefusedBeforeAnythingIsHeldFailsAndOneAlreadyHeldStaysReady() async throws {
    let (client, _) = await connectedDaemon { request, connection in
      if let id = request.id, case .listExtensions = request.body {
        connection.deliver(F.error(id: id, code: "internal_error", message: "no"))
      }
    }
    let library = ExtensionLibrary()
    await library.listPackages(client)
    #expect(library.packagesStatus == .failed && library.packagesFailure?.code == "internal_error")
    library.take(try event(["type": "extension_list", "extensions": [extensionPackageFields("a")]]), client: nil)
    #expect(library.packagesStatus == .ready && library.packagesFailure == nil)
    await library.listPackages(client)
    #expect(library.packagesStatus == .ready && library.packages.map(\.id) == ["a"])
    client.stop()
  }

  @Test func aListingLostWithTheConnectionForgetsAnEarlierRefusal() async throws {
    let (client, _) = await connectedDaemon { request, connection in
      if let id = request.id {
        connection.deliver(F.error(id: id, code: "internal_error", message: "no"))
      }
    }
    let library = ExtensionLibrary()
    await library.listPackages(client)
    await library.listMarketplaces(client)
    #expect(library.packagesFailure?.code == "internal_error" && library.marketplacesFailure?.code == "internal_error")
    client.stop()
    await library.listPackages(client)
    await library.listMarketplaces(client)
    #expect(library.packagesStatus == .failed && library.packagesFailure == nil)
    #expect(library.marketplacesStatus == .failed && library.marketplacesFailure == nil)
    // Worded by what it was: no connection to send the listing on.
    #expect(library.packagesError == .notConnected && library.marketplacesError == .notConnected)
  }
}
