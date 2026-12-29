import Foundation
import OctoboardProtocol

/// What the sheet of a request to change the extension library says, ported from the UI's
/// `dialogs/ExtensionRequestMessage.tsx` and the title and confirm texts of `dialogs/SessionRequestDialog.tsx`: the
/// sentence naming the requesting session and what it asks (to add or remove a marketplace, install a plugin, import,
/// update, turn automatic updates or a package on or off, delete or give a package new rules, create or change a
/// connector, or configure a plugin's MCP server), and under it what the call carries that the user can check, answered
/// with Approve or Refuse.
public enum ExtensionRequests {
  /// Whether `action` asks for a change to the extension library or its connectors.
  public static func isExtensionAction(_ action: ControlOutput.SessionRequestAction) -> Bool {
    switch action {
    case .addExtensionMarketplace, .removeExtensionMarketplace, .installMarketplacePlugin, .importExtension,
      .installExtensionUpdate, .setExtensionAutoUpdate, .setExtensionEnabled, .deleteExtension, .setExtensionRules,
      .createConnector, .updateConnector, .updatePluginServer, .signInConnector:
      true
    default:
      false
    }
  }

  /// Whether the request carries what its action needs, as the UI's `store/sessionRequests.ts` offers it: the fields
  /// the sentence names, a switch where the action sets one, rules and a connector's server of kinds this build knows,
  /// for a change of a connector something it changes, and for a plugin's MCP server the server and values of kinds
  /// this build knows. A request the sheet cannot describe is not offered, as a task request without its task is not.
  public static func isComplete(_ request: ControlOutput.Event.SessionRequest) -> Bool {
    guard let asked = request.extension else { return false }
    func has(_ field: String?) -> Bool { !(field ?? "").isEmpty }
    switch request.action {
    case .addExtensionMarketplace: return has(asked.source)
    case .removeExtensionMarketplace: return has(asked.marketplace)
    case .installMarketplacePlugin: return has(asked.marketplace) && has(asked.plugin) && rulesKnown(asked.rules)
    case .importExtension: return has(asked.source) && rulesKnown(asked.rules)
    case .installExtensionUpdate, .deleteExtension: return has(asked.extension)
    case .setExtensionAutoUpdate: return has(asked.extension) && asked.autoUpdate != nil
    case .setExtensionEnabled: return has(asked.extension) && asked.enabled != nil
    case .setExtensionRules: return has(asked.extension) && rulesKnown(asked.rules)
    case .createConnector:
      guard has(asked.name), let server = asked.connector else { return false }
      return serverKnown(server) && rulesKnown(asked.rules)
    case .updateConnector:
      guard has(asked.extension), asked.connector.map(serverKnown) ?? true else { return false }
      return has(asked.newName) || asked.description != nil || asked.descriptionCleared == true
        || asked.connector != nil
    case .signInConnector:
      return has(asked.extension) && has(asked.name)
        && ((asked.kind == .connector && asked.server == nil) || (asked.kind == .plugin && has(asked.server)))
    case .updatePluginServer:
      guard has(asked.extension), has(asked.server), let given = asked.pluginServer else { return false }
      return [given.variables, given.env, given.headers].allSatisfy { valuesKnown($0 ?? [:]) }
    default: return false
    }
  }

  /// Whether `rules` are there and every one matches a kind of session this build words: a rule of a newer kind cannot
  /// be shown for what it is.
  private static func rulesKnown(_ rules: [ControlOutput.ExtensionRule]?) -> Bool {
    guard let rules else { return false }
    return rules.allSatisfy {
      switch $0.sessionKinds {
      case .hub, .project, .both: true
      case .unrecognized: false
      }
    }
  }

  /// Whether every value is of a kind this build can show: a newer daemon's are not.
  private static func valuesKnown(_ values: [String: ControlOutput.ConnectorValue]) -> Bool {
    values.values.allSatisfy {
      if case .unrecognized = $0 { return false }
      return true
    }
  }

  /// Whether `server` is of a type, a transport and value kinds this build can show: a newer daemon's are not.
  private static func serverKnown(_ server: ControlOutput.ConnectorServer) -> Bool {
    switch server {
    case .local(let local): return valuesKnown(local.env)
    case .remote(let remote):
      if case .unrecognized = remote.transport { return false }
      return valuesKnown(remote.headers)
    case .unrecognized: return false
    }
  }

  /// Whether approving the request removes something, which makes Approve the destructive button of the sheet.
  public static func isDestructive(_ action: ControlOutput.SessionRequestAction) -> Bool {
    action == .deleteExtension || action == .removeExtensionMarketplace
  }

  /// The package kinds a sentence words apart; an unknown kind uses the sentence for any package.
  private static func packageKind(_ asked: ControlOutput.ExtensionAsked?) -> String? {
    switch asked?.kind {
    case .skill?: "skill"
    case .plugin?: "plugin"
    case .connector?: "connector"
    default: nil
    }
  }

  public static func titleKey(_ request: ControlOutput.Event.SessionRequest) -> String {
    let asked = request.extension
    switch request.action {
    case .addExtensionMarketplace: return "dialog.sessionRequest.addMarketplace.title"
    case .removeExtensionMarketplace: return "dialog.sessionRequest.removeMarketplace.title"
    case .installMarketplacePlugin: return "dialog.sessionRequest.installPlugin.title"
    case .importExtension: return "dialog.sessionRequest.importExtension.title"
    case .installExtensionUpdate: return "dialog.sessionRequest.updateExtension.title"
    case .setExtensionAutoUpdate:
      return asked?.autoUpdate == true
        ? "dialog.sessionRequest.enableAutoUpdate.title" : "dialog.sessionRequest.disableAutoUpdate.title"
    case .setExtensionEnabled:
      let state = asked?.enabled == true ? "enableExtension" : "disableExtension"
      if asked?.server != nil { return "dialog.sessionRequest.\(state).title.pluginServer" }
      return asked?.kind == .connector
        ? "dialog.sessionRequest.\(state).title.connector" : "dialog.sessionRequest.\(state).title"
    case .deleteExtension:
      return packageKind(asked).map { "dialog.sessionRequest.deleteExtension.title.\($0)" }
        ?? "dialog.sessionRequest.deleteExtension.title"
    case .setExtensionRules: return "dialog.sessionRequest.extensionRules.title"
    case .createConnector: return "dialog.sessionRequest.createConnector.title"
    case .updateConnector: return "dialog.sessionRequest.updateConnector.title"
    case .signInConnector: return "settings.signInPage.title"
    case .updatePluginServer: return "dialog.sessionRequest.updatePluginServer.title"
    default: return "dialog.sessionRequest.title"
    }
  }

  public static func confirmKey(_ request: ControlOutput.Event.SessionRequest) -> String {
    switch request.action {
    case .addExtensionMarketplace: "dialog.sessionRequest.addMarketplace.confirm"
    case .removeExtensionMarketplace: "dialog.sessionRequest.removeMarketplace.confirm"
    case .installMarketplacePlugin: "dialog.sessionRequest.installPlugin.confirm"
    case .importExtension: "dialog.sessionRequest.importExtension.confirm"
    case .installExtensionUpdate: "dialog.sessionRequest.updateExtension.confirm"
    case .setExtensionAutoUpdate:
      request.extension?.autoUpdate == true
        ? "dialog.sessionRequest.enableAutoUpdate.confirm" : "dialog.sessionRequest.disableAutoUpdate.confirm"
    case .setExtensionEnabled:
      request.extension?.enabled == true
        ? "dialog.sessionRequest.enableExtension.confirm" : "dialog.sessionRequest.disableExtension.confirm"
    case .deleteExtension: "dialog.sessionRequest.deleteExtension.confirm"
    case .setExtensionRules: "dialog.sessionRequest.extensionRules.confirm"
    case .createConnector: "dialog.sessionRequest.createConnector.confirm"
    case .updateConnector: "dialog.sessionRequest.updateConnector.confirm"
    case .signInConnector: "settings.extensions.connector.signIn.signIn"
    case .updatePluginServer: "dialog.sessionRequest.updatePluginServer.confirm"
    default: "dialog.sessionRequest.confirm"
    }
  }

  /// The sentence of the request: who asks and what, naming a package or marketplace by its name, else its id.
  @MainActor
  public static func question(
    _ request: ControlOutput.Event.SessionRequest, store: DeviceStore, _ words: RequestSentence.Words
  ) -> String {
    let asked = request.extension ?? ControlOutput.ExtensionAsked()
    let requesting = store.sessions[request.session]
    let session = words.isolate(RequestSentence.title(requesting, id: request.session))
    let requester = RequestSentence.requesterPhrase(
      request, requesting: requesting, session: session, store: store, words)
    func named(_ name: String?, _ id: String?) -> String { words.isolate(name ?? id ?? "") }
    func ask(_ key: String, _ arguments: [String] = []) -> String {
      words.shared("dialog.sessionRequest.question.\(key)", [requester] + arguments)
    }
    let name = named(asked.name, asked.extension)
    let kind = packageKind(asked).map { ".\($0)" } ?? ""
    switch request.action {
    case .addExtensionMarketplace: return ask("addMarketplace")
    case .removeExtensionMarketplace:
      return ask("removeMarketplace", [named(asked.marketplaceName, asked.marketplace)])
    case .installMarketplacePlugin:
      return ask(
        "installPlugin",
        [named(asked.name ?? asked.plugin, asked.plugin), named(asked.marketplaceName, asked.marketplace)])
    case .importExtension: return ask("importExtension")
    case .installExtensionUpdate: return ask("updateExtension", [name])
    case .deleteExtension: return ask("deleteExtension\(kind)", [name])
    case .setExtensionAutoUpdate:
      return ask(asked.autoUpdate == true ? "enableAutoUpdate" : "disableAutoUpdate", [name])
    case .setExtensionEnabled:
      let state = asked.enabled == true ? "enableExtension" : "disableExtension"
      if let skill = asked.skill { return ask("\(state).pluginSkill", [named(skill, skill), name]) }
      if let server = asked.server { return ask("\(state).pluginServer", [named(server, server), name]) }
      return ask("\(state)\(kind)", [name])
    case .setExtensionRules: return ask("extensionRules\(kind)", [name])
    case .createConnector: return ask("createConnector", [named(asked.name, asked.name)])
    case .updateConnector: return ask("updateConnector", [named(asked.name, asked.extension)])
    case .signInConnector: return ask("signInConnector", [asked.server.map(words.isolate) ?? name])
    case .updatePluginServer:
      return ask("updatePluginServer", [named(asked.server, asked.server), name])
    default: return ""
    }
  }

  /// A line of what the call carries: a label and its value, a path, address or command line read left to right.
  public struct Row: Equatable, Sendable {
    public var label: String
    public var value: String
    public var isCode: Bool
    /// The package whose rules as they stand now are the value, read from the library by the sheet; nil for a row
    /// whose value is `value`.
    public var currentRulesOf: String?

    public init(_ label: String, _ value: String, isCode: Bool = false, currentRulesOf: String? = nil) {
      self.label = label
      self.value = value
      self.isCode = isCode
      self.currentRulesOf = currentRulesOf
    }
  }

  /// A package's rules as the request's rows list them: one a line as the Skills and plugins section words them, or,
  /// with none, that the package reaches no session.
  @MainActor
  public static func rulesText(
    _ rules: [ControlOutput.ExtensionRule], store: DeviceStore, _ words: RequestSentence.Words,
    agentName: (String) -> String
  ) -> String {
    guard !rules.isEmpty else { return words.shared("settings.extensions.rules.reachesNone", []) }
    return rules.map { ExtensionModel.ruleLine($0, workspaces: store.workspaces, words: words, agentName: agentName) }
      .joined(separator: "\n")
  }

  /// The rows under the sentence: a marketplace's or an import's source (as the call gave it) and a marketplace's
  /// format, the kind and marketplace of a package, a connector's description and, for a create or a change, its server
  /// as the call gives it (a secret only as set or not set); for a plugin's MCP server, the values and the sign-in the
  /// call gives it; the rules an install, an import or a new connector gives the package (those the call gave, else the
  /// daemon's default, which it always tells), and for new rules the package's current rules beside them. A package the
  /// daemon names is shown by its name; an agent by `agentName`.
  @MainActor
  public static func rows(
    _ request: ControlOutput.Event.SessionRequest, store: DeviceStore, _ words: RequestSentence.Words,
    agentName: @escaping (String) -> String
  )
    -> [Row]
  {
    guard let asked = request.extension else { return [] }
    func rulesRow(_ key: String) -> Row? {
      asked.rules.map { Row(words.shared(key, []), rulesText($0, store: store, words, agentName: agentName)) }
    }
    var rows: [Row] = []
    switch request.action {
    case .addExtensionMarketplace:
      if let source = asked.source {
        rows.append(Row(words.shared("settings.extensions.marketplace.add.sourceLabel", []), source, isCode: true))
      }
      let format =
        asked.format.map { store.provider($0)?.label ?? $0 }
        ?? words.shared("settings.extensions.marketplace.format.detect", [])
      rows.append(Row(words.shared("settings.extensions.marketplace.add.formatLabel", []), format))
    case .removeExtensionMarketplace:
      if let source = asked.source {
        rows.append(Row(words.shared("settings.extensions.marketplace.add.sourceLabel", []), source, isCode: true))
      }
    case .installMarketplacePlugin:
      if let rules = rulesRow("dialog.sessionRequest.extension.rules") { rows.append(rules) }
    case .importExtension:
      if let source = asked.source {
        rows.append(Row(words.shared("settings.extensions.import.pathLabel", []), source, isCode: true))
      }
      if let rules = rulesRow("dialog.sessionRequest.extension.rules") { rows.append(rules) }
    case .createConnector, .updateConnector:
      if let newName = asked.newName {
        rows.append(Row(words.shared("dialog.sessionRequest.extension.newName", []), newName))
      }
      if let description = asked.description {
        rows.append(Row(words.shared("dialog.sessionRequest.extension.description", []), description))
      } else if asked.descriptionCleared == true {
        rows.append(
          Row(
            words.shared("dialog.sessionRequest.extension.description", []),
            words.shared("dialog.sessionRequest.extension.descriptionCleared", [])))
      }
      if let connector = asked.connector {
        rows += serverRows(connector, words, replaces: request.action == .updateConnector)
      }
      if request.action == .createConnector, let rules = rulesRow("dialog.sessionRequest.extension.rules") {
        rows.append(rules)
      }
    case .signInConnector:
      if asked.server != nil, let name = asked.name {
        rows.append(Row(words.shared("settings.extensions.kind.plugin", []), name))
      }
    case .updatePluginServer:
      if let given = asked.pluginServer { rows += pluginServerRows(given, words) }
    default:
      if let kind = asked.kind, let key = kindKey(kind) {
        rows.append(Row(words.shared("dialog.sessionRequest.extension.kind", []), words.shared(key, [])))
      }
      if let marketplace = asked.marketplaceName {
        rows.append(Row(words.shared("dialog.sessionRequest.extension.marketplace", []), marketplace))
      }
      if request.action == .setExtensionRules, let id = asked.extension {
        rows.append(Row(words.shared("dialog.sessionRequest.extension.currentRules", []), "", currentRulesOf: id))
        if let rules = rulesRow("dialog.sessionRequest.extension.newRules") { rows.append(rules) }
      }
    }
    return rows
  }

  /// What the sentence is followed by: a line on what follows, for the changes that have one.
  public static func note(_ request: ControlOutput.Event.SessionRequest, _ words: RequestSentence.Words) -> String? {
    switch request.action {
    case .removeExtensionMarketplace: words.shared("settings.extensions.marketplace.remove.message", [])
    case .setExtensionAutoUpdate:
      words.shared(
        request.extension?.autoUpdate == true
          ? "settings.extensions.autoUpdate.description.on" : "dialog.sessionRequest.extension.autoUpdateOffNote", [])
    default: nil
    }
  }

  /// Whether the change reaches sessions, which is then said to reach only new and restarted ones.
  public static func reachesSessions(_ request: ControlOutput.Event.SessionRequest) -> Bool {
    switch request.action {
    case .installMarketplacePlugin, .importExtension, .installExtensionUpdate, .setExtensionEnabled, .deleteExtension,
      .setExtensionRules, .createConnector, .updateConnector, .updatePluginServer:
      true
    default:
      false
    }
  }

  private static func kindKey(_ kind: ControlOutput.ExtensionKind) -> String? {
    switch kind {
    case .skill: "settings.extensions.kind.skill"
    case .plugin: "settings.extensions.kind.plugin"
    case .connector: "settings.extensions.kind.connector"
    case .unrecognized: nil
    }
  }

  /// The rows that show a connector's server; with `replaces`, the server of a change, which replaces the connector's
  /// whole server, also saying that the sign-in is off where the new server has none.
  private static func serverRows(
    _ server: ControlOutput.ConnectorServer, _ words: RequestSentence.Words, replaces: Bool
  ) -> [Row] {
    switch server {
    case .local(let local):
      var rows = [
        Row(
          words.shared("dialog.sessionRequest.extension.command", []),
          ConnectorWords.commandLine(local.command, local.args), isCode: true)
      ]
      if let cwd = local.cwd, !cwd.isEmpty {
        rows.append(Row(words.shared("dialog.sessionRequest.extension.workingDirectory", []), cwd, isCode: true))
      }
      if !local.env.isEmpty {
        rows.append(Row(words.shared("dialog.sessionRequest.extension.environment", []), entries(local.env, words)))
      }
      return rows
    case .remote(let remote):
      var rows = [
        Row(words.shared("dialog.sessionRequest.extension.url", []), remote.url, isCode: true),
        Row(
          words.shared("dialog.sessionRequest.extension.transport", []),
          words.shared(
            remote.transport == .sse
              ? "dialog.sessionRequest.extension.transport.sse"
              : "dialog.sessionRequest.extension.transport.streamableHttp", [])),
      ]
      if !remote.headers.isEmpty {
        rows.append(Row(words.shared("dialog.sessionRequest.extension.headers", []), entries(remote.headers, words)))
      }
      if let oauth = remote.oauth {
        rows += oauthRows(oauth, words)
      } else if replaces {
        // A change replaces the whole server, so a server with no sign-in turns one off.
        rows.append(
          Row(
            words.shared("settings.extensions.connector.oauth.title", []),
            words.shared("dialog.sessionRequest.extension.oauth.off", [])))
      }
      return rows
    case .unrecognized:
      return []
    }
  }

  /// The rows that show what a request gives a plugin's MCP server: the values of its variables, and of its
  /// environment variables or headers, each map whole as the call gives it, so an empty one takes every value back;
  /// and its sign-in with OAuth, on with the client, or off. A part the call leaves out is not a row.
  private static func pluginServerRows(_ asked: ControlOutput.PluginServerAsked, _ words: RequestSentence.Words)
    -> [Row]
  {
    var rows: [Row] = []
    let maps: [(String, [String: ControlOutput.ConnectorValue]?)] = [
      ("settings.extensions.pluginServer.variables", asked.variables),
      ("dialog.sessionRequest.extension.environment", asked.env),
      ("dialog.sessionRequest.extension.headers", asked.headers),
    ]
    for (label, values) in maps {
      guard let values else { continue }
      rows.append(
        Row(
          words.shared(label, []),
          values.isEmpty
            ? words.shared("dialog.sessionRequest.extension.valuesTakenBack", []) : entries(values, words)))
    }
    if let oauth = asked.oauth {
      rows += oauthRows(oauth, words)
    } else if asked.oauthOff == true {
      rows.append(
        Row(
          words.shared("settings.extensions.connector.oauth.title", []),
          words.shared("dialog.sessionRequest.extension.oauth.off", [])))
    }
    return rows
  }

  /// A server's values, one `name: value` a line, by name.
  private static func entries(_ values: [String: ControlOutput.ConnectorValue], _ words: RequestSentence.Words)
    -> String
  {
    values.sorted { $0.key < $1.key }.map { name, value in
      words.shared("dialog.sessionRequest.extension.entry", [words.isolate(name), valueText(value, words)])
    }.joined(separator: "\n")
  }

  /// The rows of a sign-in with OAuth: that it is on, the client its operator issued (else that one is registered at
  /// each sign-in), and that client's secret only as set or not.
  private static func oauthRows(_ oauth: ControlOutput.ConnectorOAuth, _ words: RequestSentence.Words) -> [Row] {
    var rows = [
      Row(
        words.shared("settings.extensions.connector.oauth.title", []),
        words.shared("dialog.sessionRequest.extension.oauth.on", [])),
      oauth.clientId.map {
        Row(words.shared("settings.extensions.connector.oauth.clientId", []), $0, isCode: true)
      }
        ?? Row(
          words.shared("settings.extensions.connector.oauth.clientId", []),
          words.shared("settings.extensions.connector.oauth.clientIdPlaceholder", [])),
    ]
    if let secret = oauth.clientSecret {
      rows.append(Row(words.shared("settings.extensions.connector.oauth.clientSecret", []), valueText(secret, words)))
    }
    return rows
  }

  private static func valueText(_ value: ControlOutput.ConnectorValue, _ words: RequestSentence.Words) -> String {
    switch value {
    case .plain(let plain): words.isolate(plain.text)
    case .env(let env): words.shared("dialog.sessionRequest.extension.value.env", [words.isolate(env.text)])
    case .secret(let secret):
      words.shared(
        secret.set
          ? "dialog.sessionRequest.extension.value.secretSet" : "dialog.sessionRequest.extension.value.secretNotSet", []
      )
    case .unrecognized: ""
    }
  }
}
