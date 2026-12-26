import Foundation
import OctoboardProtocol

/// What Settings' Skills, plugins and connectors section asks of the library's packages and marketplaces, apart from
/// how a screen draws them: ported from the desktop window's `settings/extensions/extensionModel.ts`,
/// `extensionWords.ts`, `packageRow.tsx`, `InstalledExtensions.tsx`, `ExtensionFilesDialog.tsx`,
/// `useMarketplaceCatalogue.ts`, `MarketplaceExtensions.tsx` and `AgentSupportTable.tsx`.
public enum ExtensionModel {
  /// Whether `pkg` can be brought up to date: it was installed from a marketplace that is still added.
  public static func updatable(_ pkg: ControlOutput.ExtensionPackage) -> Bool {
    pkg.origin == .marketplace && pkg.marketplace != nil
  }

  /// Which kind's wording a package takes in a message that names its kind (a deletion, a failed switch); a kind this
  /// build does not know is worded as a skill's.
  public static func wordedKind(_ kind: ControlOutput.ExtensionKind) -> String {
    switch kind {
    case .plugin: "plugin"
    case .connector: "connector"
    default: "skill"
    }
  }

  /// The message key of a package's kind; nil for a kind this build does not know, which is named by its id.
  public static func kindKey(_ kind: ControlOutput.ExtensionKind) -> String? {
    switch kind {
    case .skill: "settings.extensions.kind.skill"
    case .plugin: "settings.extensions.kind.plugin"
    case .connector: "settings.extensions.kind.connector"
    case .unrecognized: nil
    }
  }

  /// The words of where a package came from: shipped with the app, imported, or the marketplace it was installed from
  /// (a removed one said to be gone). An origin this build does not know is named by its id.
  public static func origin(_ pkg: ControlOutput.ExtensionPackage, _ words: RequestSentence.Words) -> String {
    switch pkg.origin {
    case .builtIn: return words.shared("settings.extensions.origin.builtIn", [])
    case .`import`: return words.shared("settings.extensions.origin.import", [])
    case .marketplace:
      if let name = pkg.marketplaceName {
        return words.shared("settings.extensions.origin.marketplace", [words.isolate(name)])
      }
      return words.shared("settings.extensions.origin.marketplaceGone", [])
    default: return pkg.origin.rawValue
    }
  }

  /// The groups the installed lists are divided into, by where their packages came from, in the order shown.
  public enum OriginGroup: String, CaseIterable, Identifiable, Sendable {
    case builtIn, imported, marketplace

    public var id: String { rawValue }

    public var titleKey: String {
      switch self {
      case .builtIn: "settings.extensions.origin.builtIn"
      case .imported: "settings.extensions.origin.import"
      case .marketplace: "settings.extensions.group.marketplace"
      }
    }

    /// The group of a package from `origin`: one whose origin this build does not know is listed with the
    /// marketplaces'.
    public init(_ origin: ControlOutput.ExtensionOrigin) {
      switch origin {
      case .builtIn: self = .builtIn
      case .`import`: self = .imported
      default: self = .marketplace
      }
    }
  }

  /// Whether the texts hold every word of `query`, without regard to case; any text holds an empty query.
  public static func textMatches(_ query: String, _ texts: String?...) -> Bool {
    let haystack = texts.map { $0 ?? "" }.joined(separator: " ").lowercased()
    return query.lowercased().split(whereSeparator: \.isWhitespace).allSatisfy { haystack.contains($0) }
  }

  /// The tabs of installed packages.
  public enum InstalledTab: Sendable { case skills, plugins }

  /// One row of an installed list: a package (a standalone skill or a plugin), or one skill a plugin holds, which is
  /// read only and acted on through its plugin.
  public struct InstalledRow: Identifiable, Equatable, Sendable {
    public var package: ControlOutput.ExtensionPackage
    /// The skill a plugin holds; nil for a row of the package itself (a plugin, or a standalone skill).
    public var pluginSkill: ControlOutput.ExtensionSkill?
    /// The name the row shows: the skill's on the Skills tab, the plugin's on the Plugins tab.
    public var name: String
    public var description: String?

    public var id: String { pluginSkill.map { "\(package.id):\($0.dir)" } ?? package.id }
  }

  /// A group of an installed list with the rows in it.
  public struct InstalledGroup: Identifiable, Equatable, Sendable {
    public var group: OriginGroup
    public var rows: [InstalledRow]
    public var id: String { group.rawValue }
  }

  /// The rows of an installed tab that match `query` by name or description, grouped by where they came from (an
  /// empty group left out). The Skills tab lists each standalone skill and each skill a plugin holds; the Plugins tab
  /// the plugins.
  public static func installed(
    _ tab: InstalledTab, packages: [ControlOutput.ExtensionPackage], query: String
  ) -> [InstalledGroup] {
    let rows: [InstalledRow]
    switch tab {
    case .plugins:
      rows = packages.filter { $0.kind == .plugin && textMatches(query, $0.name, $0.description) }.map {
        InstalledRow(package: $0, pluginSkill: nil, name: $0.name, description: $0.description)
      }
    case .skills:
      rows = packages.flatMap { pkg in
        pkg.skills.map { skill in
          InstalledRow(
            package: pkg, pluginSkill: pkg.kind == .plugin ? skill : nil, name: skill.name,
            description: skill.description)
        }
      }.filter { textMatches(query, $0.name, $0.description) }
    }
    return OriginGroup.allCases.compactMap { group in
      let held = rows.filter { OriginGroup($0.package.origin) == group }
      return held.isEmpty ? nil : InstalledGroup(group: group, rows: held)
    }
  }

  /// What a package's menu offers.
  public enum PackageAction: Equatable, Sendable { case rules, versions, delete }

  /// The menu of a standalone skill or a plugin: its rules, its versions unless it was imported (an import has the one
  /// version it was imported with; Versions is where a package is updated), and Delete unless it is built in.
  public static func actions(_ pkg: ControlOutput.ExtensionPackage) -> [PackageAction] {
    var actions: [PackageAction] = [.rules]
    if pkg.origin != .`import` { actions.append(.versions) }
    if pkg.origin != .builtIn { actions.append(.delete) }
    return actions
  }

  /// Whether a plugin's skill is given: never while the plugin is off, whatever its own switch says.
  public static func skillEnabled(_ pkg: ControlOutput.ExtensionPackage, _ skill: String) -> Bool {
    pkg.enabled && !(pkg.disabledSkills ?? []).contains(skill)
  }

  /// Whether a plugin's MCP server is given: never while the plugin is off.
  public static func serverEnabled(_ pkg: ControlOutput.ExtensionPackage, _ server: String) -> Bool {
    pkg.enabled && !(pkg.disabledServers ?? []).contains(server)
  }

  /// Whether a row carries the Disabled badge: its package is off, or, for a plugin's skill, that skill is.
  public static func showsDisabled(_ row: InstalledRow) -> Bool {
    guard let skill = row.pluginSkill else { return !row.package.enabled }
    return !skillEnabled(row.package, skill.name)
  }

  /// The session kinds a rule matches, as the rules editor offers them, in its order.
  public static let sessionKinds: [ControlOutput.ExtensionSessionKinds] = [.both, .hub, .project]

  /// The message key of the sessions a rule matches; a kind this build does not know is worded as both.
  public static func sessionKindKey(_ kinds: ControlOutput.ExtensionSessionKinds) -> String {
    switch kinds {
    case .hub: "settings.extensions.rule.sessions.hub"
    case .project: "settings.extensions.rule.sessions.project"
    default: "settings.extensions.rule.sessions.both"
    }
  }

  /// One rule in a line: the sessions, the workspaces and the agents it matches, joined by `·`. Workspaces the daemon does
  /// not hold any more are named once as gone, after those it holds; each workspace name is isolated, so names in
  /// another direction keep the separators where they belong. An agent is named by `agentName`.
  public static func ruleLine(
    _ rule: ControlOutput.ExtensionRule, workspaces: [String: ControlOutput.Workspace], words: RequestSentence.Words,
    agentName: (String) -> String
  ) -> String {
    let separator = words.shared("settings.extensions.rule.separator", [])
    let workspace =
      rule.workspaceIds.map { ids in
        (ids.compactMap { workspaces[$0].map { words.isolate($0.name) } }
          + (ids.contains { workspaces[$0] == nil }
            ? [words.shared("settings.extensions.rule.workspace.gone", [])] : []))
          .joined(separator: separator)
      } ?? words.shared("settings.extensions.rule.workspace.every", [])
    let agents: String
    if let chosen = rule.agents {
      agents =
        chosen.isEmpty
        ? words.shared("settings.extensions.rule.agents.none", [])
        : chosen.map(agentName).joined(separator: separator)
    } else {
      agents = words.shared("settings.extensions.rule.agents.every", [])
    }
    return [words.shared(sessionKindKey(rule.sessionKinds), []), workspace, agents].joined(separator: " · ")
  }

  /// A section of a package's files: the files of a plugin outside its skills' folders, or one skill's, listed by
  /// their path within its folder. A standalone skill's files are one group with no heading.
  public struct FileGroup: Equatable, Sendable {
    /// The skill whose folder the group is; nil for a plugin's own files, or the whole of a standalone skill.
    public var skill: ControlOutput.ExtensionSkill?
    public var headed: Bool
    public var entries: [FileEntry]
  }

  /// A file of a package: its path in the package and the label it is listed by.
  public struct FileEntry: Hashable, Sendable, Identifiable {
    public var path: String
    public var label: String
    public var id: String { path }
  }

  /// The files of a package grouped as the Files dialog lists them; with `scopedTo` (a plugin's skill, found by its
  /// folder, since names are not unique) only that skill's files, with no heading.
  public static func fileGroups(
    _ pkg: ControlOutput.ExtensionPackage, paths: [String], scopedTo skill: ControlOutput.ExtensionSkill? = nil
  ) -> [FileGroup] {
    guard pkg.kind == .plugin else {
      return [FileGroup(skill: nil, headed: false, entries: paths.map { FileEntry(path: $0, label: $0) })]
    }
    let folders = pkg.skills.filter { !$0.dir.isEmpty }.map { (skill: $0, prefix: "\($0.dir)/") }
    let own = paths.filter { path in !folders.contains { path.hasPrefix($0.prefix) } }
    let groups =
      [FileGroup(skill: nil, headed: true, entries: own.map { FileEntry(path: $0, label: $0) })]
      + folders.map { folder in
        FileGroup(
          skill: folder.skill, headed: true,
          entries: paths.filter { $0.hasPrefix(folder.prefix) }.map {
            FileEntry(path: $0, label: String($0.dropFirst(folder.prefix.count)))
          })
      }
    let held = groups.filter { !$0.entries.isEmpty }
    guard let skill else { return held }
    return held.filter { $0.skill?.dir == skill.dir }.map {
      FileGroup(skill: $0.skill, headed: false, entries: $0.entries)
    }
  }

  /// The file the Files dialog opens on: a plugin's skill's `SKILL.md`, else the first file listed.
  public static func openingFile(_ groups: [FileGroup], scoped: Bool) -> String? {
    let listed = groups.flatMap(\.entries)
    if scoped, let manifest = listed.first(where: { $0.label == "SKILL.md" }) { return manifest.path }
    return listed.first?.path
  }

  /// Whether `plugin`, offered by `marketplace`, is installed: the library holds the package the catalogue names for
  /// it, or one of that name from that marketplace. Only the library says so, since a catalogue does not follow a
  /// delete.
  public static func pluginInstalled(
    _ packages: [ControlOutput.ExtensionPackage], marketplace: ControlOutput.ExtensionMarketplace,
    plugin: ControlOutput.MarketplacePlugin
  ) -> Bool {
    packages.contains { pkg in
      (plugin.extension != nil && pkg.id == plugin.extension)
        || (pkg.marketplace == marketplace.id
          && pkg.name == plugin.name)
    }
  }

  /// The short status of a marketplace's row, from its catalogue.
  public enum CatalogueSummary: Equatable, Sendable {
    case notInstalled(Int)
    case allInstalled
    case offersNone
    case failed
  }

  /// What a marketplace's row says of its catalogue; nil while it is read.
  public static func catalogueSummary(
    _ catalogue: MarketplaceCatalogue, packages: [ControlOutput.ExtensionPackage],
    marketplace: ControlOutput.ExtensionMarketplace
  ) -> CatalogueSummary? {
    if catalogue.status == .failed { return .failed }
    guard let plugins = catalogue.plugins else { return nil }
    if plugins.isEmpty { return .offersNone }
    let left = plugins.filter { !pluginInstalled(packages, marketplace: marketplace, plugin: $0) }.count
    return left == 0 ? .allInstalled : .notInstalled(left)
  }

  /// The agents whose marketplace format a new marketplace can be read in, in the daemon's order.
  public static func marketplaceFormats(_ providers: [ControlOutput.ProviderInfo]) -> [String] {
    providers.filter(\.marketplaceFormat).map(\.id)
  }

  /// The message key of how an agent takes one kind of content; a delivery this build does not know reads as
  /// unsupported.
  public static func deliveryKey(_ delivery: ControlOutput.ExtensionDelivery) -> String {
    switch delivery {
    case .native: "settings.extensions.support.native"
    case .fallback: "settings.extensions.support.fallback"
    default: "settings.extensions.support.unsupported"
    }
  }

  /// One agent's line of the support table: how it takes skills, a plugin's MCP servers (and connectors, given
  /// wherever those are), whole plugins, and whether a server the library gives wins over the account's own of its
  /// name.
  public struct SupportRow: Equatable, Sendable, Identifiable {
    public var agent: String
    public var skills: ControlOutput.ExtensionDelivery
    public var mcpServers: ControlOutput.ExtensionDelivery
    public var plugins: ControlOutput.ExtensionDelivery
    public var overridesAccount: Bool
    public var id: String { agent }
  }

  /// The support table's lines, for each agent Settings lists, in its order.
  public static func supportRows(added: [String]?, providers: [ControlOutput.ProviderInfo]) -> [SupportRow] {
    AgentList.listed(added: added, providers: providers).compactMap { agent in
      guard let provider = providers.first(where: { $0.id == agent }) else { return nil }
      let support = provider.capabilities.extensions
      return SupportRow(
        agent: agent, skills: support.skills, mcpServers: support.pluginMcpServers, plugins: support.plugins,
        overridesAccount: provider.capabilities.overridesAccountMcpServers)
    }
  }
}
