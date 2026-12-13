import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func decode<T: Decodable>(_ type: T.Type, _ fields: F.Fields) throws -> T {
  try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: fields))
}

private func check(_ fields: F.Fields) throws -> ControlOutput.ConnectionCheck {
  try decode(ControlOutput.ConnectionCheck.self, fields.merging(["at": 1]) { old, _ in old })
}

/// A plugin's MCP server as the daemon lists it.
private func serverFields(_ name: String = "docs", local: Bool = true, extra: F.Fields = [:]) -> F.Fields {
  let definition: F.Fields =
    local
    ? [
      "type": "local", "command": "npx", "args": ["serve", "${ROOT}"],
      "env": ["TOKEN": ["kind": "env", "text": "${TOKEN}"] as F.Fields] as F.Fields,
    ]
    : [
      "type": "remote", "url": "https://x.example/${REGION}/mcp", "transport": "streamable_http", "headers": F.Fields(),
    ]
  let base: F.Fields = [
    "name": name, "revision": 1, "definition": definition,
    "named_variables": local
      ? [["name": "ROOT", "places": ["args"]] as F.Fields] : [["name": "REGION", "places": ["url"]] as F.Fields],
  ]
  return base.merging(extra) { _, new in new }
}

private func server(_ name: String = "docs", local: Bool = true, extra: F.Fields = [:]) throws
  -> ControlOutput.PluginServer
{
  try decode(ControlOutput.PluginServer.self, serverFields(name, local: local, extra: extra))
}

private func plugin(_ id: String, name: String, servers: [F.Fields], extra: F.Fields = [:]) throws
  -> ControlOutput.ExtensionPackage
{
  let fields: F.Fields = [
    "id": id, "kind": "plugin", "origin": "import", "name": name, "skills": [F.Fields](), "auto_update": false,
    "enabled": true, "created_at": 0, "current_version": "v1",
    "versions": [["id": "v1", "path": "/v", "installed_at": 0] as F.Fields],
    "servers": servers.map { $0["name"] as? String ?? "" }, "plugin_servers": servers,
  ]
  return try decode(ControlOutput.ExtensionPackage.self, fields.merging(extra) { _, new in new })
}

struct ServerStatusTests {
  private func status(
    off: Bool = false, secret: Bool = false, missing: [String] = [], signingIn: Bool = false,
    signIn: ControlOutput.ConnectorSignInState? = nil, connection: F.Fields? = nil, overridden: Bool = false
  ) throws -> ServerStatus {
    ServerStatus(
      off: off, secretNotSet: secret, missingVariables: missing, signingIn: signingIn, signIn: signIn,
      connection: try connection.map(check), overridden: overridden)
  }

  @Test func theStatusIsTheFirstThatHoldsInTheDesktopsOrder() throws {
    #expect(try status(off: true, secret: true, signIn: .expired) == .disabled)
    #expect(try status(secret: true, missing: ["A"]) == .valuesNotSet)
    #expect(try status(secret: true) == .secretNotSet)
    #expect(try status(missing: ["A"], signIn: .expired) == .variablesNotSet)
    #expect(try status(signingIn: true, signIn: .expired) == .signingIn)
    #expect(try status(signIn: .expired, connection: ["result": "connected"]) == .expired)
    #expect(try status(signIn: .signedOut) == .signedOut)
    #expect(try status(signIn: .signedIn, connection: ["result": "auth_required"]) == .authRequired)
    #expect(try status(connection: ["result": "unreachable"], overridden: true) == .unreachable)
    #expect(try status(connection: ["result": "left_out"], overridden: true) == .leftOut)
    #expect(try status(connection: ["result": "connected", "tools": 3], overridden: true) == .overridden)
    #expect(try status(signIn: .signedIn, connection: ["result": "connected", "tools": 3]) == .connected(tools: 3))
    #expect(try status(signIn: .signedIn) == .signedIn)
    #expect(try status() == .notTested)
    // A result this build does not know reads as failed.
    #expect(try status(connection: ["result": "half_open"]) == .failed)
  }

  @Test func onlyAConnectionWithToolsHasAToolBadge() {
    #expect(ServerStatus.connected(tools: 4).toolBadge == 4)
    #expect(ServerStatus.connected(tools: 0).toolBadge == nil)
    #expect(ServerStatus.connected(tools: nil).toolBadge == nil)
    #expect(ServerStatus.signedIn.toolBadge == nil)
  }

  @Test func theTonesFollowTheSeverity() {
    #expect(ServerStatus.expired.tone == .danger)
    #expect(ServerStatus.signedOut.tone == .warning)
    #expect(ServerStatus.signingIn.tone == .accent)
    #expect(ServerStatus.connected(tools: 1).tone == .success)
    #expect(ServerStatus.notTested.tone == .neutral)
  }

  @Test func aTestsNoteSaysWhyAndCarriesTheStatusOrExitCode() throws {
    #expect(
      ConnectionWords.note(try check(["result": "left_out", "reason": "variable_not_set"]))
        == .init("settings.extensions.connection.reason.variableNotSet"))
    #expect(
      ConnectionWords.note(try check(["result": "left_out", "reason": "brand_new"]))
        == .init("settings.extensions.connection.reason.unknown", ["brand_new"]))
    let http = try #require(
      ConnectionWords.note(try check(["result": "failed", "failure": "http_status", "status": 502])))
    #expect(http.arguments == ["502"])
    #expect(ConnectionWords.note(try check(["result": "connected", "tools": 2])) == nil)
    #expect(ConnectionWords.tools(try check(["result": "connected", "tools": 2])) == 2)
  }

  @Test func theServersOwnWordsAreLeftOutBesideAReasonItWasNotTried() throws {
    #expect(
      ConnectionWords.detail(try check(["result": "failed", "failure": "start_failed", "message": "ENOENT"]))
        == "ENOENT")
    #expect(
      ConnectionWords.detail(try check(["result": "left_out", "reason": "secret_not_set", "message": "no secret"]))
        == nil)
    #expect(ConnectionWords.detail(try check(["result": "failed", "message": ""])) == nil)
  }

  @Test func anOverridesLineNamesTheAccountOrProjectWhereTheDeviceHoldsIt() throws {
    func entry(_ fields: F.Fields) throws -> ControlOutput.ServerOverriddenBy {
      try decode(ControlOutput.ServerOverriddenBy.self, fields.merging(["agent": "claude"]) { old, _ in old })
    }
    let account = try entry(["source": "account_config", "account": "a1"])
    #expect(OverrideWords.source(account, accountName: "Work", projectName: nil) == .accountNamed("Work"))
    #expect(OverrideWords.source(account, accountName: nil, projectName: nil) == .account)
    let project = try entry(["source": "project_config", "project": "p1"])
    #expect(OverrideWords.source(project, accountName: nil, projectName: "site") == .project("site"))
    #expect(OverrideWords.source(project, accountName: nil, projectName: nil) == .projectGone)
    #expect(
      OverrideWords.source(try entry(["source": "agent_default"]), accountName: nil, projectName: nil) == .unknown)
    #expect(OverrideWords.lineKey(.accountNamed("Work")) == "settings.extensions.overridden.accountNamed")
    #expect(OverrideWords.lineKey(.projectGone) == "settings.extensions.overridden.projectGone")
    #expect(OverrideWords.lineKey(.unknown) == "settings.extensions.overridden.unknownSource")
  }

  @Test func anExpiredSignInSaysWhatMovedThePluginServersAddress() throws {
    let moved = try decode(
      ControlOutput.ConnectorSignIn.self,
      ["state": "expired", "expiry": "address_changed", "address_changed_through": "variable"])
    #expect(
      SignInWords.expiryKey(moved, pluginServer: true) == "settings.extensions.pluginServer.signIn.expiredVariable")
    let plain = try decode(ControlOutput.ConnectorSignIn.self, ["state": "expired", "error": "invalid_grant"])
    #expect(SignInWords.expiryKey(plain, pluginServer: true) != SignInWords.expiryKey(moved, pluginServer: true))
  }

  @Test func aConnectorAndAPluginServerAreKeyedApartAndCarryTheirOwnSignIn() throws {
    let pkg = try plugin(
      "p1", name: "tools",
      servers: [
        serverFields(
          "forum", local: false,
          extra: [
            "oauth": F.Fields(), "sign_in": ["state": "signed_out", "waiting_run": 4] as F.Fields,
            "overridden_by": [["agent": "claude", "source": "account_config"] as F.Fields],
          ])
      ], extra: ["disabled_servers": ["forum"]])
    let held = try #require(pkg.pluginServers?.first)
    let server = LibraryServer(plugin: pkg, server: held)
    #expect(server.pluginServer && server.key == LibraryServer.key("p1", "forum"))
    #expect(server.key != LibraryServer.key("p1", nil))
    #expect(server.off && server.status == .disabled)
    #expect(server.signingIn && server.overriddenBy.count == 1)
  }
}

struct PluginServerWordsTests {
  @Test func theRowsListEveryPluginsServersByPluginThenNameAndTheSearchFindsThem() throws {
    let packages = [
      try plugin("p2", name: "zeta", servers: [serverFields("b"), serverFields("a", local: false)]),
      try plugin("p1", name: "alpha", servers: [serverFields("c")]),
    ]
    #expect(PluginServerWords.rows(packages, query: "").map(\.server.name) == ["c", "a", "b"])
    #expect(PluginServerWords.rows(packages, query: "zeta").map(\.server.name) == ["a", "b"])
    #expect(PluginServerWords.rows(packages, query: "x.example").map(\.server.name) == ["a"])
    #expect(PluginServerWords.server(packages, plugin: "p2", name: "a")?.server.name == "a")
    #expect(PluginServerWords.server(packages, plugin: "p1", name: "a") == nil)
  }

  @Test func aVariablesPlacesAndTheURLsMissingVariablesAreRead() throws {
    let remote = try server(local: false, extra: ["missing_variables": ["REGION"]])
    #expect(PluginServerWords.places(remote, "REGION") == [.url])
    #expect(PluginServerWords.places(remote, "OTHER").isEmpty)
    #expect(PluginServerWords.urlVariablesMissing(remote) == ["REGION"])
  }
}

struct PluginServerDraftTests {
  @Test func theDraftHasACardPerNamedVariableAndPerDeclaredEntryThenTheUsersOwn() throws {
    let held = try server(
      extra: [
        "variables": [
          "ROOT": ["kind": "plain", "text": "/srv"] as F.Fields, "OLD": ["kind": "secret", "set": true] as F.Fields,
        ] as F.Fields,
        "env": ["DEBUG": ["kind": "plain", "text": "1"] as F.Fields] as F.Fields,
      ])
    let draft = PluginServerDraft(held)
    #expect(draft.variables.map(\.entry.name) == ["ROOT", "OLD"])
    #expect(draft.variables.allSatisfy { !$0.inherit })
    #expect(draft.entries.map(\.entry.name) == ["TOKEN", "DEBUG"])
    #expect(draft.entries.map(\.inherit) == [true, false])
    #expect(draft.entries.map(\.added) == [false, true])
    #expect(!draft.oauth)
  }

  @Test func aSaveSendsEveryValueGivenEachMapWholeWithTheRevisionTheEditsBeganFrom() throws {
    let held = try server()
    var edit = PluginServerEdit()
    edit.change(held) { draft in
      draft.variables[0].setKind(.value(.plain))
      draft.variables[0].entry.text = "/srv"
    }
    guard case .updatePluginServer(let request)? = edit.save(plugin: "p1", server: held) else {
      Issue.record("no save")
      return
    }
    #expect(request.extension == "p1" && request.server == "docs" && request.baseRevision == 1)
    #expect(request.variables == .value(["ROOT": .plain(.init(text: "/srv"))]))
    #expect(request.env == .value([:]))
    #expect(request.headers == .absent && request.oauth == .absent)
  }

  @Test func aRemoteServersSaveSendsItsSignInOrNullForNone() throws {
    let held = try server(local: false)
    var edit = PluginServerEdit()
    edit.change(held) { $0.oauth = true }
    guard case .updatePluginServer(let on)? = edit.save(plugin: "p1", server: held) else {
      Issue.record("no save")
      return
    }
    #expect(on.oauth.value != nil && on.headers == .value([:]))
    edit.change(held) { $0.oauth = false }
    guard case .updatePluginServer(let off)? = edit.save(plugin: "p1", server: held) else {
      Issue.record("no save")
      return
    }
    #expect(off.oauth == .null)
  }

  @Test func aChangeElsewhereHoldsTheSaveUntilReloadAndASaveOutIsNotOne() throws {
    var edit = PluginServerEdit()
    let held = try server()
    edit.change(held) { $0.variables[0].setKind(.value(.plain)) }
    let moved = try server(extra: ["revision": 2])
    #expect(edit.changedElsewhere(moved, saving: false))
    #expect(!edit.changedElsewhere(moved, saving: true))
    #expect(edit.save(plugin: "p1", server: moved) == nil)
    edit.reload()
    #expect(!edit.changedElsewhere(moved, saving: false) && edit.edited == nil)
    edit.refused = true
    #expect(edit.changedElsewhere(moved, saving: true))
    #expect(PluginServerEdit.isChangedElsewhere(.daemon(DaemonError(code: "plugin_server_changed", message: ""))))
    #expect(!PluginServerEdit.isChangedElsewhere(.daemon(DaemonError(code: "internal_error", message: ""))))
  }

  @Test func anEntryOfTheUsersOwnNeedsANameThatIsWellFormedAndNotRepeated() throws {
    let held = try server()
    var edit = PluginServerEdit()
    edit.change(held) { $0.entries.append(PluginCard(entry: ConnectorEntry(), inherit: false, added: true)) }
    #expect(edit.entryProblems(held) == [nil, .nameRequired])
    #expect(edit.save(plugin: "p1", server: held) == nil)
    edit.change(held) { $0.entries[1].entry.name = "TOKEN" }
    #expect(edit.entryProblems(held) == [nil, .nameRepeated])
  }

  @Test func aPluginUpdateBringsNewCardsAndKeepsTheEdits() throws {
    var edit = PluginServerEdit()
    edit.change(try server()) { draft in
      draft.variables[0].setKind(.value(.plain))
      draft.variables[0].entry.text = "/srv"
    }
    let updated = try server(
      extra: [
        "named_variables": [
          ["name": "ROOT", "places": ["args"]] as F.Fields, ["name": "PORT", "places": ["args"]] as F.Fields,
        ]
      ])
    let draft = edit.draft(updated)
    #expect(draft.variables.map(\.entry.name) == ["ROOT", "PORT"])
    #expect(draft.variables[0].entry.text == "/srv" && draft.variables[1].inherit)
  }

  @Test func anEntryThePluginStopsDeclaringStaysAsTheUsersOwnWithAValueAndGoesWhenInherited() throws {
    let held = try server(
      extra: [
        "definition": [
          "type": "local", "command": "npx", "args": [String](),
          "env": [
            "TOKEN": ["kind": "env", "text": "${TOKEN}"] as F.Fields,
            "MODE": ["kind": "plain", "text": "a"] as F.Fields,
          ] as F.Fields,
        ] as F.Fields
      ])
    var edit = PluginServerEdit()
    edit.change(held) { draft in
      guard let index = draft.entries.firstIndex(where: { $0.entry.name == "MODE" }) else { return }
      draft.entries[index].setKind(.value(.plain))
      draft.entries[index].entry.text = "b"
    }
    let updated = try server()
    let entries = edit.draft(updated).orderedEntries(updated)
    // TOKEN, still declared and left to the plugin, keeps its card; MODE, given a value, becomes the user's own.
    #expect(entries.map(\.entry.name) == ["TOKEN", "MODE"])
    #expect(entries.map(\.added) == [false, true])
    #expect(entries[1].entry.text == "b")
    // Left to the plugin, an entry it no longer declares goes.
    var untouched = PluginServerEdit()
    untouched.change(held) { _ in }
    #expect(untouched.draft(updated).entries.map(\.entry.name) == ["TOKEN"])
  }

  @Test func anInheritedCardIsKeyedApartFromAUsersEntryOfTheSameName() throws {
    var edit = PluginServerEdit()
    let before = try server(extra: [
      "definition": ["type": "local", "command": "npx", "args": [String](), "env": F.Fields()] as F.Fields
    ])
    edit.change(before) {
      $0.entries.append(PluginCard.given("TOKEN", .plain(.init(text: "x")), scope: "env", added: true))
    }
    // The plugin comes to declare TOKEN: its inherited card and the user's own of that name are both kept, apart.
    let entries = edit.draft(try server()).entries
    #expect(entries.filter { $0.entry.name == "TOKEN" }.count == 2)
    #expect(Set(entries.map(\.id)).count == entries.count)
  }

  @Test func signInIsUnavailableOverSSEAndAtAnInsecureAddressThatNamesNoVariable() throws {
    func remote(_ url: String, transport: String = "streamable_http") throws -> ControlOutput.PluginServer {
      try server(
        local: false,
        extra: [
          "named_variables": [F.Fields](),
          "definition": ["type": "remote", "url": url, "transport": transport, "headers": F.Fields()] as F.Fields,
        ])
    }
    #expect(PluginServerDraft.oauthUnavailable(try remote("https://x.example/mcp", transport: "sse")) == .sse)
    #expect(PluginServerDraft.oauthUnavailable(try remote("http://x.example/mcp")) == .insecure)
    #expect(PluginServerDraft.oauthUnavailable(try remote("http://127.0.0.1:8080/mcp")) == nil)
    #expect(PluginServerDraft.oauthUnavailable(try remote("https://x.example/mcp")) == nil)
    #expect(PluginServerDraft.oauthUnavailable(try server(local: false)) == nil)
  }
}
