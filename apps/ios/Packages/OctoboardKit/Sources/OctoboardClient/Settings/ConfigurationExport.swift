import Foundation
import OctoboardProtocol

/// What the export dialog chooses, region by region ("The export dialog" in
/// `docs/product/configuration-export-and-import-dialogs.md`): the workspaces and projects (for one workspace, which of its
/// projects), whether their full paths are written, the sections of Settings and the agent accounts. Nothing is chosen
/// to begin with but the workspaces, with every project of one.
public struct ConfigurationExportChoices: Equatable, Sendable {
  /// The sections an export offers: those whose settings a document can carry, but Keyboard shortcuts, which the phone
  /// holds none of (writing an empty set would reset the shortcuts of a desktop window that imports the file).
  public static let sections = ConfigurationSections.all

  /// The workspace in hand, offered as the first choice; nil where there is none.
  public var workspace: ControlOutput.Workspace?
  public var workspaces: ControlInput.ExportedWorkspaces
  /// The projects of the workspace exported that the user left out rather than the ones chosen, so a project added while
  /// the choice is open is chosen too.
  public var excludedProjects: Set<String> = []
  /// The keyword the choice of projects is narrowed by, kept so that leaving the workspace scope and coming back shows it
  /// as it was; a different workspace starts with none.
  public var projectFilter = ""
  public var includePaths = false
  public var included: Set<ControlInput.SettingsSection> = []
  public var includeAccounts = false
  /// The extension library's connectors, which travel without their secrets and sign-ins.
  public var includeConnectors = false

  public init(workspace: ControlOutput.Workspace? = nil) {
    self.workspace = workspace
    workspaces = workspace == nil ? .all : .one
  }

  /// The sections chosen, in Settings order.
  public var sections: [ControlInput.SettingsSection] { Self.sections.filter { included.contains($0) } }

  /// Whether nothing at all is chosen, which leaves Export unavailable.
  public var nothing: Bool { workspaces == .none && included.isEmpty && !includeAccounts && !includeConnectors }

  /// A project's path is the only one the choice is about: with no workspace exported there is none to record.
  public var pathsApply: Bool { workspaces != .none }

  /// The workspace exported, when exactly one is.
  public var exportedWorkspace: ControlOutput.Workspace? { workspaces == .one ? workspace : nil }

  /// The projects of the workspace exported, by name, for the choice of them; nil where the daemon does not read the
  /// choice (`host.export_projects` is false) or no workspace is exported, which exports every project.
  @MainActor
  public func workspaceProjects(in store: DeviceStore) -> [ControlOutput.Project]? {
    guard store.host?.exportProjects == true, let workspace = exportedWorkspace else { return nil }
    return store.projects.values.filter { $0.workspaceId == workspace.id }.sorted { $0.isNamedBefore($1) }
  }

  public func isChosen(_ project: String) -> Bool { !excludedProjects.contains(project) }

  /// How many of `projects` are chosen.
  public func chosenCount(in projects: [ControlOutput.Project]) -> Int {
    projects.filter { isChosen($0.id) }.count
  }

  /// Whether every one of `projects` (the ones shown) is chosen, which Select all then offers to undo.
  public func allChosen(in projects: [ControlOutput.Project]) -> Bool {
    projects.allSatisfy { isChosen($0.id) }
  }

  /// Chooses or leaves out each of `projects`.
  public mutating func setChosen(_ projects: [ControlOutput.Project], _ chosen: Bool) {
    for project in projects {
      if chosen { excludedProjects.remove(project.id) } else { excludedProjects.insert(project.id) }
    }
  }

  /// The request for the document. `workspaceProjects` are the exported workspace's projects, which the request lists the
  /// chosen ones of; nil where the daemon does not read the list (`host.export_projects` is false), which exports
  /// every project of the workspace.
  public func request(workspaceProjects: [ControlOutput.Project]?) -> ControlInput.RequestBody.ExportConfiguration {
    ControlInput.RequestBody.ExportConfiguration(
      workspace: exportedWorkspace?.id, workspaces: workspaces,
      projects: exportedWorkspace == nil ? nil : workspaceProjects?.filter { isChosen($0.id) }.map(\.id),
      settingsSections: sections, includeAccounts: includeAccounts,
      includeConnectors: includeConnectors ? true : nil, includePaths: pathsApply ? includePaths : nil)
  }

  public static func note(_ section: ControlInput.SettingsSection) -> SettingsText {
    switch section {
    case .general: .shared("configuration.export.general.description.basic")
    case .git: .shared("configuration.export.git.description")
    case .agentBehavior: .shared("configuration.export.agentBehavior.projectScope.description")
    case .keyboardShortcuts: .shared("configuration.export.shortcuts.description")
    case .cleanup: .shared("configuration.export.cleanup.description")
    case .appearance, .unrecognized: .verbatim("")
    }
  }

  /// The name offered for saving: the application's, and for one workspace that workspace's, with what a file name cannot
  /// hold (a control character, `/`, `\`, `:`, `*`, `?`, `"`, `<`, `>`, `|`) taken out as a space and runs of spaces
  /// made one.
  public static func fileName(workspace: String?, application: String = "octoboard") -> String {
    let forbidden = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:*?\"<>|"))
    let safe = (workspace ?? "").unicodeScalars.map { forbidden.contains($0) ? " " : String($0) }.joined()
      .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return safe.isEmpty ? "\(application)-configuration.json" : "\(application)-\(safe).json"
  }

  /// The document as the file holds it: what the daemon sent with the settings this client holds of the chosen sections
  /// added to its `settings`, indented as the desktop window writes it.
  public static func file(
    _ document: ControlOutput.ConfigurationDocument, held: ClientSettings, sections: [ControlInput.SettingsSection]
  )
    throws -> Data
  {
    var json = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(document))
    if case .object(var root) = json, case .object(var settings)? = root["settings"] {
      for (key, value) in ClientSettingsDocument.fields(held, sections: sections) { settings[key] = value }
      root["settings"] = .object(settings)
      json = .object(root)
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return try encoder.encode(json) + Data("\n".utf8)
  }
}
