import Foundation
import OctoboardProtocol

/// One variable, or one environment variable or header, as the plugin server editor holds it: its entry, and whether it
/// is left to what the plugin and the environment give (`inherit`: no value of the user's own). Ported from the desktop
/// window's `PluginCard` (`settings/extensions/pluginServerDraft.ts`).
public struct PluginCard: Identifiable, Equatable, Sendable {
  public var entry: ConnectorEntry
  /// No value of the user's own: a variable's comes from the environment, an entry's is the plugin's own.
  public var inherit: Bool
  /// An environment variable or header of the user's own, not one the plugin declares (always false for a variable).
  public var added: Bool

  public init(entry: ConnectorEntry, inherit: Bool, added: Bool) {
    self.entry = entry
    self.inherit = inherit
    self.added = added
  }

  public var id: String { entry.id }

  /// How a card's value is kept: left to what the plugin and the environment give, or as one of the entry's kinds.
  public enum Kind: Hashable, Sendable {
    case inherit
    case value(ConnectorValueKind)
  }

  public var kind: Kind { inherit ? .inherit : .value(entry.kind) }

  /// The card with its value kept as `kind`: back to what the plugin and the environment give for `inherit`, else as
  /// that kind, its text cleared unless it is a secret's.
  public mutating func setKind(_ kind: Kind) {
    switch kind {
    case .inherit:
      inherit = true
    case .value(let value):
      inherit = false
      entry.setKind(value)
    }
  }

  /// Whether the card keeps a secret that has no value: neither a stored one nor one typed.
  public var secretUnset: Bool {
    !inherit && entry.kind == .secret && !entry.holdsStored && entry.text.isEmpty
  }

  /// A card left to what gives it its value, keyed apart from a value given to an entry of the same name (one of the
  /// user's own that the plugin came to declare), so a list never holds two cards of one id.
  static func inherited(_ name: String, scope: String) -> PluginCard {
    PluginCard(entry: ConnectorEntry(id: "declared:\(scope):\(name)", name: name), inherit: true, added: false)
  }

  static func given(_ name: String, _ value: ControlOutput.ConnectorValue, scope: String, added: Bool) -> PluginCard {
    PluginCard(entry: ConnectorDraft.entry(name: name, value: value, scope: scope), inherit: false, added: added)
  }
}

/// What the plugin server editor edits, and how it turns into the values `update_plugin_server` takes, ported from the
/// desktop window's `settings/extensions/pluginServerDraft.ts`.
public struct PluginServerDraft: Equatable, Sendable {
  /// The variables the plugin names, then those given a value that it no longer names.
  public var variables: [PluginCard]
  /// The environment variables of a local server, or the request headers of a remote one: those the plugin declares,
  /// then the user's own.
  public var entries: [PluginCard]
  /// The app signs in to the server with OAuth.
  public var oauth: Bool
  public var clientId: String
  public var clientSecret: ConnectorEntry

  /// The draft of `server` as the library holds it now.
  public init(_ server: ControlOutput.PluginServer) {
    let givenVariables = server.variables ?? [:]
    let named = (server.namedVariables ?? []).map(\.name)
    variables =
      named.map { name in
        givenVariables[name].map { PluginCard.given(name, $0, scope: "variable", added: false) }
          ?? PluginCard.inherited(name, scope: "variable")
      }
      + givenVariables.filter { !named.contains($0.key) }.sorted { $0.key < $1.key }.map {
        PluginCard.given($0.key, $0.value, scope: "variable", added: false)
      }
    let scope = Self.scope(server)
    let declared = Self.declaredNames(server)
    let givenEntries = (Self.isLocal(server) ? server.env : server.headers) ?? [:]
    entries =
      declared.map { name in
        givenEntries[name].map { PluginCard.given(name, $0, scope: scope, added: false) }
          ?? PluginCard.inherited(name, scope: scope)
      }
      + givenEntries.filter { !declared.contains($0.key) }.sorted { $0.key < $1.key }.map {
        PluginCard.given($0.key, $0.value, scope: scope, added: true)
      }
    oauth = server.oauth != nil
    clientId = server.oauth?.clientId ?? ""
    clientSecret = ConnectorEntry(kind: .secret)
    if case .secret(let secret) = server.oauth?.clientSecret, secret.set { clientSecret.stored = true }
  }

  /// Whether the server is a local one, its entries then environment variables, else a remote one's request headers.
  public static func isLocal(_ server: ControlOutput.PluginServer) -> Bool {
    if case .local? = PluginServerWords.knownDefinition(server) { return true }
    return false
  }

  /// The values the plugin declares for its environment variables or headers, by name; none for a server this build
  /// cannot show.
  public static func declaredEntries(_ server: ControlOutput.PluginServer) -> [String: ControlOutput.ConnectorValue] {
    switch PluginServerWords.knownDefinition(server) {
    case .local(let local)?: local.env
    case .remote(let remote)?: remote.headers
    default: [:]
    }
  }

  /// The names the plugin declares, in the order shown.
  static func declaredNames(_ server: ControlOutput.PluginServer) -> [String] {
    declaredEntries(server).keys.sorted()
  }

  private static func scope(_ server: ControlOutput.PluginServer) -> String { isLocal(server) ? "env" : "header" }

  /// The draft, edits that began from an earlier listing, as `server` as the library lists it now shapes it: a variable
  /// the plugin now names (an update brought it) has a card, one it no longer names keeps its card only while it holds
  /// a value, and so for an environment variable or header, which becomes the user's own where the plugin stops
  /// declaring it with a value given. The edits themselves are kept.
  public func reconciled(with server: ControlOutput.PluginServer) -> PluginServerDraft {
    var draft = self
    let named = (server.namedVariables ?? []).map(\.name)
    draft.variables =
      variables.filter { named.contains($0.entry.name) || !$0.inherit }
      + named.filter { name in !variables.contains { $0.entry.name == name } }.map {
        PluginCard.inherited($0, scope: "variable")
      }
    let scope = Self.scope(server)
    let declared = Self.declaredNames(server)
    draft.entries =
      entries.compactMap { card -> PluginCard? in
        if card.added || declared.contains(card.entry.name) { return card }
        guard !card.inherit else { return nil }
        var mine = card
        mine.added = true
        return mine
      }
      + declared.filter { name in !entries.contains { !$0.added && $0.entry.name == name } }.map {
        PluginCard.inherited($0, scope: scope)
      }
    return draft
  }

  /// The entries in the order the editor shows them: those the plugin declares, in its order, then the user's own in
  /// theirs.
  public func orderedEntries(_ server: ControlOutput.PluginServer) -> [PluginCard] {
    let declared = Self.declaredNames(server)
    let plugins = entries.filter { !$0.added }.sorted {
      (declared.firstIndex(of: $0.entry.name) ?? .max) < (declared.firstIndex(of: $1.entry.name) ?? .max)
    }
    return plugins + entries.filter(\.added)
  }

  /// What is wrong with the name of each of `cards` (the user's own entries are the only ones whose names are typed),
  /// over every entry the server would have.
  public static func entryProblems(_ cards: [PluginCard], server: ControlOutput.PluginServer)
    -> [ConnectorDraft.EntryProblem?]
  {
    let entries = cards.map(\.entry)
    return cards.indices.map { index in
      cards[index].added ? ConnectorDraft.entryProblem(entries, at: index, header: !isLocal(server)) : nil
    }
  }

  /// Why the app cannot sign in to the server, if it cannot: it is over SSE, or at an `http` address other than a
  /// loopback one where the URL names no variable (a variable may fill in anything, which the daemon judges at the
  /// sign-in).
  public enum OAuthUnavailable: Sendable { case sse, insecure }

  public static func oauthUnavailable(_ server: ControlOutput.PluginServer) -> OAuthUnavailable? {
    guard case .remote(let remote)? = PluginServerWords.knownDefinition(server) else { return nil }
    guard remote.transport == .streamableHttp else { return .sse }
    if urlNamesVariable(server) { return nil }
    guard let url = URL(string: remote.url), let scheme = url.scheme?.lowercased() else { return .insecure }
    if scheme == "https" { return nil }
    guard scheme == "http", let host = url.host?.lowercased() else { return .insecure }
    let loopback =
      host == "localhost" || host == "::1" || host == "[::1]"
      || (host.hasPrefix("127.") && host.split(separator: ".").count == 4
        && host.split(separator: ".").allSatisfy { Int($0) != nil })
    return loopback ? nil : .insecure
  }

  /// Whether the URL of the server names a variable.
  public static func urlNamesVariable(_ server: ControlOutput.PluginServer) -> Bool {
    (server.namedVariables ?? []).contains { $0.places.contains(.url) }
  }

  private static func values(_ cards: [PluginCard]) -> [String: ControlInput.ConnectorValueInput] {
    var values: [String: ControlInput.ConnectorValueInput] = [:]
    for card in cards where !card.inherit { values[card.entry.name] = card.entry.input }
    return values
  }

  /// The request a save sends: every value the user gave, each map whole (an empty one takes every value back), and
  /// for a remote server the sign-in, `null` where it is off, with the revision the edits began from.
  public func request(
    plugin: String, server: ControlOutput.PluginServer, baseRevision: Int
  ) -> ControlInput.RequestBody.UpdatePluginServer {
    let entries = Self.values(entries)
    var request = ControlInput.RequestBody.UpdatePluginServer(
      extension: plugin, server: server.name, variables: .value(Self.values(variables)), baseRevision: baseRevision)
    if Self.isLocal(server) {
      request.env = .value(entries)
    } else {
      request.headers = .value(entries)
      request.oauth =
        oauth && Self.oauthUnavailable(server) == nil
        ? .value(ConnectorDraft.oauthInput(clientId: clientId, clientSecret: clientSecret)) : .null
    }
    return request
  }
}

/// The plugin server editor's edits over the server as the library holds it, ported from the desktop window's
/// `PluginServerEditorDialog.tsx`: until the first edit the draft follows the library; an edit keeps the server's
/// `revision` it began from, so a change made elsewhere meanwhile is told, never replaced unseen (a refusal of the
/// daemon, `plugin_server_changed`, says the same). A plugin update meanwhile changes what the draft's cards are and
/// keeps the edits.
public struct PluginServerEdit: Equatable, Sendable {
  public private(set) var edited: Edited?
  /// Whether the daemon refused the last save because the server changed meanwhile.
  public var refused = false

  public struct Edited: Equatable, Sendable {
    public var draft: PluginServerDraft
    public var revision: Int
  }

  public init() {}

  /// The draft shown: the edits as the server now shapes them, else the server as held.
  public func draft(_ server: ControlOutput.PluginServer) -> PluginServerDraft {
    edited.map { $0.draft.reconciled(with: server) } ?? PluginServerDraft(server)
  }

  public mutating func change(_ server: ControlOutput.PluginServer, _ apply: (inout PluginServerDraft) -> Void) {
    var draft = draft(server)
    apply(&draft)
    edited = Edited(draft: draft, revision: edited?.revision ?? server.revision)
  }

  /// Whether the server's values changed elsewhere since the edits began, as the library says or the daemon refused the
  /// save for. While a save is out (`saving`), the revision's move is that save's own broadcast.
  public func changedElsewhere(_ server: ControlOutput.PluginServer, saving: Bool) -> Bool {
    if refused { return true }
    guard !saving, let edited else { return false }
    return server.revision != edited.revision
  }

  /// Reload: drops the edits for the server's values as they stand.
  public mutating func reload() {
    edited = nil
    refused = false
  }

  /// The problems of the user's own entries' names, in the order the editor shows the entries.
  public func entryProblems(_ server: ControlOutput.PluginServer) -> [ConnectorDraft.EntryProblem?] {
    PluginServerDraft.entryProblems(draft(server).orderedEntries(server), server: server)
  }

  /// The request a save sends; nil while a name has a problem, the server changed elsewhere, or its definition cannot
  /// be shown (nothing to save then).
  public func save(plugin: String, server: ControlOutput.PluginServer) -> ControlInput.RequestBody? {
    guard PluginServerWords.knownDefinition(server) != nil, entryProblems(server).allSatisfy({ $0 == nil }),
      !changedElsewhere(server, saving: false)
    else { return nil }
    return .updatePluginServer(
      draft(server).request(plugin: plugin, server: server, baseRevision: edited?.revision ?? server.revision))
  }

  /// Whether a save's refusal is the daemon saying the server changed meanwhile, which keeps the edits.
  public static func isChangedElsewhere(_ error: RequestError) -> Bool {
    if case .daemon(let error) = error { return error.code == "plugin_server_changed" }
    return false
  }
}
