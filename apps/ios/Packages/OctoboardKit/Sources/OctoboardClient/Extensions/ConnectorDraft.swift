import Foundation
import OctoboardProtocol

/// How a value of an environment variable or a request header is kept: as written, with its `${VAR}` references filled
/// in from the launch's environment, or in the system's credential store.
public enum ConnectorValueKind: String, CaseIterable, Hashable, Sendable {
  case plain, env, secret

  public var labelKey: String { "settings.extensions.connector.kind.\(rawValue)" }
}

/// One environment variable or request header as the connector editor holds it, ported from the desktop window's
/// `EntryDraft` (`settings/extensions/connectorDraft.ts`).
public struct ConnectorEntry: Identifiable, Equatable, Sendable {
  /// The entry's identity for the list, never sent.
  public var id: String
  public var name: String
  public var kind: ConnectorValueKind
  /// The plain or `${VAR}` text, or for a secret the new value typed (blank keeps or leaves it unset).
  public var text: String
  /// A secret the connector already holds is set and not cleared: kept unless a new value is typed (Replace), and only
  /// under the name it was stored under (`storedName`).
  public var stored: Bool
  public var storedName: String
  /// Replace was pressed on a stored secret: a new value is typed in its place.
  public var replacing: Bool

  public init(
    id: String = UUID().uuidString, name: String = "", kind: ConnectorValueKind = .plain, text: String = "",
    stored: Bool = false, storedName: String = "", replacing: Bool = false
  ) {
    self.id = id
    self.name = name
    self.kind = kind
    self.text = text
    self.stored = stored
    self.storedName = storedName
    self.replacing = replacing
  }

  /// Whether the entry's secret is still the one the connector stores: not cleared, and not renamed, as a secret is kept
  /// under its entry's name.
  public var holdsStored: Bool { stored && name == storedName }

  /// Clear: the stored secret is no longer set.
  public mutating func clear() {
    stored = false
    text = ""
  }

  /// Replace (`true`) or Keep current (`false`) of a stored secret.
  public mutating func replace(_ replacing: Bool) {
    self.replacing = replacing
    text = ""
  }

  /// A change of how the value is kept: a plain or `${VAR}` text does not carry over, a typed secret does.
  public mutating func setKind(_ kind: ConnectorValueKind) {
    self.kind = kind
    if kind != .secret { text = "" }
  }

  var input: ControlInput.ConnectorValueInput {
    switch kind {
    case .plain: return .plain(.init(text: text))
    case .env: return .env(.init(text: text))
    case .secret:
      if !holdsStored || replacing, !text.isEmpty { return .secret(.init(value: text)) }
      return .secret(.init(set: holdsStored))
    }
  }
}

/// What the connector editor edits, and how it turns into the server `create_connector` and `update_connector` take,
/// ported from the desktop window's `ConnectorDraft` (`settings/extensions/connectorDraft.ts`).
public struct ConnectorDraft: Equatable, Sendable {
  public enum ServerType: String, CaseIterable, Hashable, Sendable { case local, remote }

  public enum Transport: String, CaseIterable, Hashable, Sendable {
    case streamableHttp, sse

    public var labelKey: String { "settings.extensions.connector.transport.\(rawValue)" }

    var input: ControlInput.ConnectorTransport { self == .sse ? .sse : .streamableHttp }
  }

  /// The arguments the connector had and the text they were shown as: sent as they were while the text is as shown,
  /// since a blank argument or one holding a line break cannot be told apart in the text.
  public struct KeptArguments: Equatable, Sendable {
    public var text: String
    public var list: [String]
  }

  public var name = ""
  public var description = ""
  public var type = ServerType.local
  public var command = ""
  /// The arguments, one to a line.
  public var args = ""
  public var keptArgs: KeptArguments?
  public var cwd = ""
  public var env: [ConnectorEntry] = []
  public var url = ""
  public var transport = Transport.streamableHttp
  public var headers: [ConnectorEntry] = []
  /// The remote server signs in with OAuth (streamable HTTP only).
  public var oauth = false
  /// The client id its operator issued; blank to register a client at each sign-in.
  public var clientId = ""
  /// That client's secret, always of the secret kind; sent only with a client id.
  public var clientSecret = ConnectorEntry(kind: .secret)

  public init() {}

  /// The draft of a connector named `name` whose server is `server` (a stored one, or a copy of an account's server);
  /// a server of a type this build does not know gives a blank one. Each entry is keyed by the name it is stored under,
  /// so the draft rebuilt from the same record keeps its rows.
  public init(name: String, description: String?, server: ControlOutput.ConnectorServer) {
    self.name = name
    self.description = description ?? ""
    switch server {
    case .local(let local):
      type = .local
      command = local.command
      args = local.args.joined(separator: "\n")
      keptArgs = KeptArguments(text: args, list: local.args)
      cwd = local.cwd ?? ""
      env = Self.entries(local.env, scope: "env")
    case .remote(let remote):
      type = .remote
      url = remote.url
      transport = remote.transport == .sse ? .sse : .streamableHttp
      headers = Self.entries(remote.headers, scope: "header")
      oauth = remote.oauth != nil
      clientId = remote.oauth?.clientId ?? ""
      if case .secret(let secret) = remote.oauth?.clientSecret, secret.set { clientSecret.stored = true }
    case .unrecognized:
      break
    }
  }

  /// A value of a kind this build does not know is held as an unset secret, so that saving cannot write a guess in its
  /// place.
  private static func entries(_ values: [String: ControlOutput.ConnectorValue], scope: String) -> [ConnectorEntry] {
    values.sorted { $0.key < $1.key }.map { entry(name: $0.key, value: $0.value, scope: scope) }
  }

  /// The entry of a value stored under `name`, keyed by its scope and name so a draft rebuilt from the same record keeps
  /// its rows.
  static func entry(name: String, value: ControlOutput.ConnectorValue, scope: String) -> ConnectorEntry {
    var entry = ConnectorEntry(id: "\(scope):\(name)", name: name)
    switch value {
    case .plain(let plain):
      entry.text = plain.text
    case .env(let env):
      entry.kind = .env
      entry.text = env.text
    case .secret(let secret):
      entry.kind = .secret
      entry.stored = secret.set
      entry.storedName = secret.set ? name : ""
    case .unrecognized:
      entry.kind = .secret
    }
    return entry
  }

  /// The variables of a local command or the headers of a remote server, as the type chosen shows them.
  public var entries: [ConnectorEntry] {
    get { type == .local ? env : headers }
    set {
      if type == .local { env = newValue } else { headers = newValue }
    }
  }

  /// Whether the OAuth switch is on and can be: a server over SSE does not sign in with OAuth.
  public var signsInWithOAuth: Bool { oauth && transport == .streamableHttp }

  /// The server the draft describes, as the daemon takes it: a stored secret not replaced, cleared or renamed is kept
  /// (`set: true`), a typed one sent as its value. The arguments are those the connector had while their text is as it
  /// was shown, else the draft's non-blank lines.
  public var serverInput: ControlInput.ConnectorServerInput {
    switch type {
    case .local:
      let list =
        keptArgs?.text == args
        ? keptArgs?.list ?? []
        : args.split(separator: "\n", omittingEmptySubsequences: false).map(String.init).filter {
          !$0.trimmingCharacters(in: .whitespaces).isEmpty
        }
      return .local(
        .init(command: command, args: list, env: Self.values(env), cwd: cwd.isEmpty ? nil : cwd))
    case .remote:
      return .remote(
        .init(
          url: url, transport: transport.input, headers: Self.values(headers),
          oauth: signsInWithOAuth ? oauthInput : nil))
    }
  }

  /// How the remote server signs in with OAuth: its client id where one is given, and that client's secret where it is
  /// kept or typed (left out, a secret the connector held is removed).
  private var oauthInput: ControlInput.ConnectorOAuthInput {
    Self.oauthInput(clientId: clientId, clientSecret: clientSecret)
  }

  static func oauthInput(clientId: String, clientSecret: ConnectorEntry) -> ControlInput.ConnectorOAuthInput {
    guard !clientId.isEmpty else { return .init() }
    let kept = clientSecret.holdsStored || !clientSecret.text.isEmpty
    return .init(clientId: clientId, clientSecret: kept ? clientSecret.input : nil)
  }

  private static func values(_ entries: [ConnectorEntry]) -> [String: ControlInput.ConnectorValueInput] {
    var values: [String: ControlInput.ConnectorValueInput] = [:]
    for entry in entries { values[entry.name] = entry.input }
    return values
  }

  /// The server of a parsed MCP JSON as `create_connector` takes it, as written: its values as they are, its secrets
  /// (there are none to keep) not set, and its arguments as they are; nil for a type this build does not know.
  public static func serverInput(of server: ControlOutput.ConnectorServer) -> ControlInput.ConnectorServerInput? {
    func values(_ held: [String: ControlOutput.ConnectorValue]) -> [String: ControlInput.ConnectorValueInput] {
      held.mapValues { value in
        switch value {
        case .plain(let plain): .plain(.init(text: plain.text))
        case .env(let env): .env(.init(text: env.text))
        default: .secret(.init(set: false))
        }
      }
    }
    switch server {
    case .local(let local):
      return .local(.init(command: local.command, args: local.args, env: values(local.env), cwd: local.cwd))
    case .remote(let remote):
      return .remote(
        .init(
          url: remote.url, transport: remote.transport == .sse ? .sse : .streamableHttp,
          headers: values(remote.headers), oauth: remote.oauth.map { .init(clientId: $0.clientId) }))
    case .unrecognized:
      return nil
    }
  }

  // MARK: Validation
  //
  // The field rules are the daemon's case table, `apps/daemon/testdata/connector_field_cases.json`, which
  // `ConnectorFieldCasesTests` runs here as the daemon (`coordinator/extensions/connectors/tests.rs`) and the desktop
  // window (`connectorFieldCases.test.ts`) run it.

  public enum NameProblem: String, Sendable { case nameRequired, nameInvalid, nameReserved }

  public enum EntryProblem: String, Sendable { case nameRequired, nameInvalid, nameRepeated }

  /// The name of Octoboard's own MCP server, which no connector can be named (compared without regard to case).
  public static let reservedName = "octoboard"

  /// What is wrong with a connector's `name`: blank, ill-formed (letters, digits, `-` and `_`, at most 64), or the
  /// reserved one.
  public static func nameProblem(_ name: String) -> NameProblem? {
    if name.isEmpty { return .nameRequired }
    let allowed = name.unicodeScalars.allSatisfy { $0.isASCII && (isAlphanumeric($0) || $0 == "-" || $0 == "_") }
    if !allowed || name.unicodeScalars.count > 64 { return .nameInvalid }
    if name.lowercased() == reservedName { return .nameReserved }
    return nil
  }

  /// Whether `url` is one a remote connector can have: `http` or `https` with a host, holding no whitespace.
  public static func isConnectorURL(_ url: String) -> Bool {
    let lower = url.lowercased()
    guard let scheme = ["https://", "http://"].first(where: lower.hasPrefix) else { return false }
    let rest = url.dropFirst(scheme.count)
    guard let first = rest.unicodeScalars.first, first != "/" else { return false }
    return !url.unicodeScalars.contains { $0.properties.isWhitespace }
  }

  /// What is wrong with the name of the entry at `index` of `entries`: blank, ill-formed (a variable: letters, digits
  /// and `_`, not starting with a digit; a header: an HTTP token), or one an earlier entry has (a header's compared
  /// without regard to case, as HTTP does). A secret with no value is no problem: it is a secret that is not set.
  public static func entryProblem(_ entries: [ConnectorEntry], at index: Int, header: Bool) -> EntryProblem? {
    let name = entries[index].name
    if name.isEmpty { return .nameRequired }
    if !(header ? isHeaderName(name) : isVariableName(name)) { return .nameInvalid }
    let same: (String) -> Bool = header ? { $0.lowercased() == name.lowercased() } : { $0 == name }
    if entries[..<index].contains(where: { same($0.name) }) { return .nameRepeated }
    return nil
  }

  /// The problems the editor says under its fields at submit; empty when the draft can be saved.
  public struct Problems: Equatable, Sendable {
    public var name: NameProblem?
    public var commandMissing = false
    public var urlInvalid = false
    public var entries: [EntryProblem?] = []

    public var isEmpty: Bool { name == nil && !commandMissing && !urlInvalid && entries.allSatisfy { $0 == nil } }
  }

  public var problems: Problems {
    Problems(
      name: Self.nameProblem(name), commandMissing: type == .local && command.isEmpty,
      urlInvalid: type == .remote && !Self.isConnectorURL(url),
      entries: entries.indices.map { Self.entryProblem(entries, at: $0, header: type == .remote) })
  }

  private static func isAlphanumeric(_ scalar: Unicode.Scalar) -> Bool {
    ("a"..."z").contains(scalar) || ("A"..."Z").contains(scalar) || ("0"..."9").contains(scalar)
  }

  static func isVariableName(_ name: String) -> Bool {
    guard let first = name.unicodeScalars.first, !("0"..."9").contains(first) else { return false }
    return name.unicodeScalars.allSatisfy { $0.isASCII && (isAlphanumeric($0) || $0 == "_") }
  }

  static func isHeaderName(_ name: String) -> Bool {
    let marks = "!#$%&'*+.^_`|~-".unicodeScalars
    return name.unicodeScalars.allSatisfy { $0.isASCII && (isAlphanumeric($0) || marks.contains($0)) }
  }
}

/// The connector editor's edits over the connector as the library holds it, ported from the desktop window's
/// `ConnectorEditorDialog.tsx`: until the first edit the draft is the stored one, following changes made elsewhere; an
/// edit keeps the revision it began from, so a save names it as `base_revision` and a change made elsewhere meanwhile is
/// told, never replaced unseen.
public struct ConnectorEdit: Equatable, Sendable {
  /// The edited draft and the revision the edits started from; nil before the first edit.
  public private(set) var edited: Edited?
  /// Whether the daemon refused the last save because the connector changed meanwhile.
  public var refused = false
  /// The draft a new connector starts from: blank, or filled in from an account's server.
  public var started: ConnectorDraft

  public struct Edited: Equatable, Sendable {
    public var draft: ConnectorDraft
    public var revision: Int?
  }

  public init(started: ConnectorDraft = ConnectorDraft()) {
    self.started = started
  }

  /// The draft shown: the edits, else the connector being edited as held, else the one a new connector starts from.
  public func draft(editing: ControlOutput.ExtensionPackage?) -> ConnectorDraft {
    if let edited { return edited.draft }
    if let editing, let server = editing.connector {
      return ConnectorDraft(name: editing.name, description: editing.description, server: server)
    }
    return started
  }

  /// Changes the draft.
  public mutating func change(editing: ControlOutput.ExtensionPackage?, _ apply: (inout ConnectorDraft) -> Void) {
    var draft = draft(editing: editing)
    apply(&draft)
    edited = Edited(draft: draft, revision: edited.map(\.revision) ?? editing?.connectorRevision)
  }

  /// Whether the connector changed elsewhere since the edits began, as the library says or the daemon refused the save
  /// for. While a save is out (`saving`), the revision's move is that save's own broadcast.
  public func changedElsewhere(editing: ControlOutput.ExtensionPackage?, saving: Bool) -> Bool {
    if refused { return true }
    guard !saving, let edited, let editing else { return false }
    return editing.connectorRevision != edited.revision
  }

  /// Reload: drops the edits for the connector as it stands.
  public mutating func reload() {
    edited = nil
    refused = false
  }

  /// The request a save sends: `update_connector` for a connector being edited, with the revision the edits started
  /// from, else `create_connector`; nil while the draft has a problem or the connector changed elsewhere.
  public func save(editing: ControlOutput.ExtensionPackage?) -> ControlInput.RequestBody? {
    let draft = draft(editing: editing)
    guard draft.problems.isEmpty, !changedElsewhere(editing: editing, saving: false) else { return nil }
    let description = draft.description
    guard let editing else {
      return .createConnector(
        .init(name: draft.name, description: description.isEmpty ? nil : description, server: draft.serverInput))
    }
    return .updateConnector(
      .init(
        extension: editing.id, name: draft.name, description: description.isEmpty ? .null : .value(description),
        server: draft.serverInput, baseRevision: edited.map(\.revision) ?? editing.connectorRevision))
  }

  /// Whether a save's refusal is the daemon saying the connector changed meanwhile, which keeps the edits.
  public static func isChangedElsewhere(_ error: RequestError) -> Bool {
    if case .daemon(let error) = error { return error.code == "connector_changed" }
    return false
  }
}
