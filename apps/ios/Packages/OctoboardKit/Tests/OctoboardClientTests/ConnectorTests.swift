import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures
private typealias C = ConfigurationFixtures

private func connector(_ id: String = "c1", server: F.Fields, revision: Int = 1, extra: F.Fields = [:]) throws
  -> ControlOutput.ExtensionPackage
{
  let fields: F.Fields = [
    "id": id, "kind": "connector", "origin": "created", "name": id, "skills": [F.Fields](), "auto_update": false,
    "enabled": true, "created_at": 0, "current_version": "v1",
    "versions": [["id": "v1", "path": "/v/v1", "installed_at": 0] as F.Fields], "connector": server,
    "connector_revision": revision,
  ]
  let frame = F.frame(["type": "extension_list", "extensions": [F.merged(fields, extra)]])
  guard case .extensionList(let list) = try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
  else { throw CancellationError() }
  return list.extensions[0]
}

private func server(_ fields: F.Fields) throws -> ControlOutput.ConnectorServer {
  try JSONDecoder().decode(ControlOutput.ConnectorServer.self, from: JSONSerialization.data(withJSONObject: fields))
}

private func encoded(_ input: ControlInput.ConnectorServerInput) throws -> NSDictionary {
  let data = try JSONEncoder().encode(input)
  return try JSONSerialization.jsonObject(with: data) as? NSDictionary ?? [:]
}

private let local: F.Fields = [
  "type": "local", "command": "npx", "args": ["-y", "", "two words"], "cwd": "/srv",
  "env": [
    "LEVEL": ["kind": "plain", "text": "info"] as F.Fields, "HOME_DIR": ["kind": "env", "text": "${HOME}"] as F.Fields,
    "TOKEN": ["kind": "secret", "set": true] as F.Fields,
  ] as F.Fields,
]

private let remote: F.Fields = [
  "type": "remote", "url": "https://docs.example.com/mcp", "transport": "streamable_http",
  "headers": ["Authorization": ["kind": "secret", "set": false] as F.Fields] as F.Fields,
  "oauth": ["client_id": "app", "client_secret": ["kind": "secret", "set": true] as F.Fields] as F.Fields,
]

struct ConnectorWordsTests {
  @Test func aLocalServersCommandLineQuotesEachPartThatIsEmptyOrHoldsWhitespaceAQuoteOrABackslash() {
    #expect(ConnectorWords.commandLine("npx", ["serve", "--all"]) == "npx serve --all")
    #expect(
      ConnectorWords.commandLine("/opt/my tools/run", ["", "a\"b", "it's", "c:\\d", "tab\there", "q\u{1} z"])
        == "\"/opt/my tools/run\" \"\" \"a\\\"b\" \"it's\" \"c:\\\\d\" \"tab\\there\" \"q\\u0001 z\"")
    #expect(ConnectorWords.commandLine("run", ["é/ü", "a=b"]) == "run é/ü a=b")
    // The spaces of JavaScript's `\s` quote a part, and a character it does not count as one does not.
    #expect(
      ConnectorWords.commandLine("run", ["a\u{FEFF}b", "a\u{A0}b", "a\u{2028}b"])
        == "run \"a\u{FEFF}b\" \"a\u{A0}b\" \"a\u{2028}b\"")
    #expect(ConnectorWords.commandLine("run", ["a\u{85}b", "a\u{200B}b"]) == "run a\u{85}b a\u{200B}b")
  }

  @Test func aServerReadsAsItsCommandLineOrURLAndANewerKindAsNothing() throws {
    #expect(ConnectorWords.target(try server(local)) == "npx -y \"\" \"two words\"")
    #expect(ConnectorWords.target(try server(remote)) == "https://docs.example.com/mcp")
    let newer = try server(["type": "socket", "path": "/run/mcp"])
    #expect(ConnectorWords.target(newer) == "")
    #expect(!ConnectorWords.isKnown(newer))
    #expect(ConnectorWords.isLocal(try server(local)) == true)
  }

  @Test func aSecretThatIsNotSetKeepsTheConnectorFromSessions() throws {
    #expect(!ConnectorWords.hasUnsetSecret(try server(local)))
    #expect(ConnectorWords.hasUnsetSecret(try server(remote)))
    var unsetVariable = local
    unsetVariable["env"] = ["TOKEN": ["kind": "secret", "set": false] as F.Fields] as F.Fields
    #expect(ConnectorWords.hasUnsetSecret(try server(unsetVariable)))
    // A value of a kind this build does not know is not read as a secret that is not set.
    unsetVariable["env"] = ["TOKEN": ["kind": "vault"] as F.Fields] as F.Fields
    #expect(!ConnectorWords.hasUnsetSecret(try server(unsetVariable)))
    var oauthOnly = remote
    oauthOnly["headers"] = F.Fields()
    let unsetSecret: F.Fields = ["kind": "secret", "set": false]
    oauthOnly["oauth"] = ["client_id": "app", "client_secret": unsetSecret] as F.Fields
    #expect(ConnectorWords.hasUnsetSecret(try server(oauthOnly)))
  }

  @Test func theAppOffersCancelWhileASignInWaitsAndSignOutWhileSignedInButNeverSignIn() throws {
    let signedOut = try connector(server: remote, extra: ["connector_sign_in": ["state": "signed_out"] as F.Fields])
    #expect(LibraryServer(connector: signedOut).signInActions == .init(cancel: false, signOut: false))
    let waiting = try connector(
      server: remote, extra: ["connector_sign_in": ["state": "signed_out", "waiting_run": 4] as F.Fields])
    #expect(LibraryServer(connector: waiting).signInActions == .init(cancel: true, signOut: false))
    let signedIn = try connector(
      server: remote, extra: ["connector_sign_in": ["state": "signed_in", "signed_in_at": 5] as F.Fields])
    #expect(LibraryServer(connector: signedIn).signInActions == .init(cancel: false, signOut: true))
    // Signed in while a new sign-in waits: Cancel, and Sign out held until the sign-in ends.
    let renewing = try connector(
      server: remote,
      extra: ["connector_sign_in": ["state": "signed_in", "signed_in_at": 5, "waiting_run": 6] as F.Fields])
    #expect(LibraryServer(connector: renewing).signInActions == .init(cancel: true, signOut: true, signOutHeld: true))
    // An expired sign-in is told to be redone on the daemon's computer: the app offers nothing for it.
    let expired = try connector(
      server: remote, extra: ["connector_sign_in": ["state": "expired", "error": "revoked"] as F.Fields])
    #expect(ConnectorWords.signInState(expired.connectorSignIn) == .expired)
    #expect(LibraryServer(connector: expired).signInActions == .init(cancel: false, signOut: false))
    let later = try connector(server: remote, extra: ["connector_sign_in": ["state": "later"] as F.Fields])
    #expect(ConnectorWords.signInState(later.connectorSignIn) == .signedOut)
    // A remote server without OAuth has no sign-in, whatever the listing says.
    var plainRemote = remote
    plainRemote["oauth"] = nil
    #expect(!ConnectorWords.signsInWithOAuth(try connector(server: plainRemote)))
    // A local command, or a remote server without OAuth, has no sign-in at all.
    #expect(!ConnectorWords.signsInWithOAuth(try connector(server: local)))
    #expect(
      LibraryServer(connector: try connector(server: local)).signInActions == .init(cancel: false, signOut: false))
  }

  @Test func theWorkingDirectoryNoteNamesTheAgentsThatStartAServerThereInTheDaemonsOrder() throws {
    func provider(_ id: String, cwd: Bool) throws -> ControlOutput.ProviderInfo {
      var fields = F.provider(id: id, label: id)
      var capabilities = fields["capabilities"] as? F.Fields ?? [:]
      capabilities["connector_cwd"] = cwd
      fields["capabilities"] = capabilities
      return try JSONDecoder().decode(
        ControlOutput.ProviderInfo.self, from: try JSONSerialization.data(withJSONObject: fields))
    }
    let providers = [
      try provider("codex", cwd: true), try provider("gemini", cwd: false), try provider("claude", cwd: true),
      try provider("grok", cwd: false),
    ]
    #expect(ConnectorWords.cwdAgents(providers) == ["codex", "claude"])
    #expect(ConnectorWords.cwdAgents([]) == [])
  }

  @Test func theTabMatchesAConnectorByNameDescriptionAndTargetAndListsNothingElse() throws {
    let packages = [
      try connector("docs", server: remote, extra: ["description": "Search the manuals"]),
      try connector("files", server: local),
      try connector("skill", server: local, extra: ["kind": "skill"]),
    ]
    #expect(ConnectorWords.connectors(packages, query: "example.com").map(\.id) == ["docs"])
    #expect(ConnectorWords.connectors(packages, query: "MANUALS search").map(\.id) == ["docs"])
    #expect(ConnectorWords.connectors(packages, query: "files").map(\.id) == ["files"])
    #expect(ConnectorWords.connectors(packages, query: "").map(\.id) == ["docs", "files"])
    #expect(ConnectorWords.connectors(packages, query: "npx").map(\.id) == ["files"])
  }

  @Test func onlyTheEndOfAnAlreadyOverSignInIsNotAnError() {
    let refused = { (code: String) in RequestError.daemon(DaemonError(code: code, message: "")) }
    #expect(ConnectorWords.isSignInOver(refused("connector_sign_in_not_running")))
    #expect(!ConnectorWords.isSignInOver(refused("unknown_extension")))
    #expect(!ConnectorWords.isSignInOver(.connectionLost))
  }
}

struct ConnectorDraftTests {
  @Test func aStoredServerSavesBackAsItWasWithItsSecretKept() throws {
    let draft = ConnectorDraft(name: "files", description: nil, server: try server(local))
    #expect(draft.args == "-y\n\ntwo words")
    let sent = try encoded(draft.serverInput)
    // The blank argument survives while the text is as shown.
    #expect(sent["args"] as? [String] == ["-y", "", "two words"])
    #expect(sent["cwd"] as? String == "/srv")
    let env = sent["env"] as? [String: [String: Any]]
    #expect(env?["TOKEN"]?["set"] as? Bool == true)
    #expect(env?["HOME_DIR"]?["kind"] as? String == "env")
  }

  @Test func editedArgumentsAreTheNonBlankLines() throws {
    var draft = ConnectorDraft(name: "files", description: nil, server: try server(local))
    draft.args = "-y\n  \nserve"
    #expect(try encoded(draft.serverInput)["args"] as? [String] == ["-y", "serve"])
  }

  @Test func aSecretRenamedClearedOrReplacedIsNoLongerKept() throws {
    var draft = ConnectorDraft(name: "files", description: nil, server: try server(local))
    let index = try #require(draft.env.firstIndex { $0.name == "TOKEN" })
    func token() throws -> [String: Any]? {
      (try encoded(draft.serverInput)["env"] as? [String: [String: Any]])?[draft.env[index].name]
    }
    draft.env[index].replace(true)
    #expect(try token()?["set"] as? Bool == true)
    draft.env[index].text = "new"
    #expect(try token()?["value"] as? String == "new")
    draft.env[index].replace(false)
    draft.env[index].name = "API_TOKEN"
    #expect(try token()?["set"] as? Bool == false)
    draft.env[index].name = "TOKEN"
    draft.env[index].clear()
    #expect(try token()?["set"] as? Bool == false)
  }

  @Test func anOAuthClientSecretIsSentOnlyWithAClientIDAndOverSSETheSignInIsOff() throws {
    var draft = ConnectorDraft(name: "docs", description: "Docs", server: try server(remote))
    #expect(draft.clientSecret.holdsStored)
    let oauth = try encoded(draft.serverInput)["oauth"] as? [String: Any]
    #expect(oauth?["client_id"] as? String == "app")
    #expect((oauth?["client_secret"] as? [String: Any])?["set"] as? Bool == true)
    draft.clientId = ""
    #expect((try encoded(draft.serverInput)["oauth"] as? [String: Any])?.isEmpty == true)
    draft.transport = .sse
    #expect(try encoded(draft.serverInput)["oauth"] == nil)
  }

  @Test func theNameURLAndEntriesAreCheckedAsTheDesktopChecksThem() {
    #expect(ConnectorDraft.nameProblem("") == .nameRequired)
    #expect(ConnectorDraft.nameProblem("has space") == .nameInvalid)
    #expect(ConnectorDraft.nameProblem(String(repeating: "a", count: 65)) == .nameInvalid)
    #expect(ConnectorDraft.nameProblem("OctoBoard") == .nameReserved)
    #expect(ConnectorDraft.nameProblem("git-hub_2") == nil)
    #expect(ConnectorDraft.nameProblem(String(repeating: "a", count: 64)) == nil)
    #expect(ConnectorDraft.nameProblem("naïve") == .nameInvalid)
    #expect(ConnectorDraft.nameProblem("dot.name") == .nameInvalid)
    #expect(ConnectorDraft.isConnectorURL("HTTPS://mcp.example.com/mcp"))
    #expect(ConnectorDraft.isConnectorURL("http://localhost:3000"))
    #expect(!ConnectorDraft.isConnectorURL("https://"))
    #expect(!ConnectorDraft.isConnectorURL("https:///path"))
    #expect(!ConnectorDraft.isConnectorURL("ftp://mcp.example.com"))
    #expect(!ConnectorDraft.isConnectorURL("https://mcp.example.com/a b"))
    let variables = ["LEVEL", "9LIVES", "LEVEL", ""].map { ConnectorEntry(name: $0) }
    #expect(
      variables.indices.map { ConnectorDraft.entryProblem(variables, at: $0, header: false) } == [
        nil, .nameInvalid, .nameRepeated, .nameRequired,
      ])
    let headers = ["Accept", "accept", "X-Token!"].map { ConnectorEntry(name: $0) }
    #expect(
      headers.indices.map { ConnectorDraft.entryProblem(headers, at: $0, header: true) } == [nil, .nameRepeated, nil])
    var draft = ConnectorDraft()
    draft.type = .remote
    #expect(draft.problems.urlInvalid && !draft.problems.commandMissing && draft.problems.name == .nameRequired)
  }

  @Test func aStoredRemoteServerWithNothingEditedSavesBackAsItWas() throws {
    let stored = try server(remote)
    var draft = ConnectorDraft(name: "docs", description: nil, server: stored)
    #expect(draft.signsInWithOAuth && draft.clientId == "app")
    let sent = try encoded(draft.serverInput)
    #expect(sent["url"] as? String == "https://docs.example.com/mcp")
    #expect(sent["transport"] as? String == "streamable_http")
    #expect((sent["headers"] as? [String: [String: Any]])?["Authorization"]?["set"] as? Bool == false)
    #expect((sent["oauth"] as? [String: Any])?["client_id"] as? String == "app")
    #expect(((sent["oauth"] as? [String: Any])?["client_secret"] as? [String: Any])?["set"] as? Bool == true)
    draft.transport = .sse
    #expect(try encoded(draft.serverInput)["transport"] as? String == "sse")
    #expect(!draft.signsInWithOAuth)
  }

  @Test func theWorkingDirectoryIsNamedOnlyWhereOneIsTyped() throws {
    var draft = ConnectorDraft(name: "files", description: nil, server: try server(local))
    draft.cwd = ""
    #expect(try encoded(draft.serverInput)["cwd"] == nil)
  }

  @Test func anArgumentHoldingALineBreakSurvivesWhileTheTextIsAsShown() throws {
    var fields = local
    fields["args"] = ["a", "b\nc"]
    var draft = ConnectorDraft(name: "files", description: nil, server: try server(fields))
    #expect(try encoded(draft.serverInput)["args"] as? [String] == ["a", "b\nc"])
    draft.args += "\nd"
    #expect(try encoded(draft.serverInput)["args"] as? [String] == ["a", "b", "c", "d"])
  }

  @Test func aServerOrValueOrTransportThisBuildDoesNotKnowIsHeldAsSomethingSavingCannotGuess() throws {
    let blank = ConnectorDraft(name: "x", description: "d", server: try server(["type": "socket"]))
    #expect(blank.name == "x" && blank.description == "d" && blank.command.isEmpty && blank.env.isEmpty)
    var unknownValue = local
    unknownValue["env"] = ["K": ["kind": "vault", "path": "x"] as F.Fields] as F.Fields
    let draft = ConnectorDraft(name: "files", description: nil, server: try server(unknownValue))
    #expect(draft.env.first?.kind == .secret && draft.env.first?.stored == false)
    let env = try encoded(draft.serverInput)["env"] as? [String: [String: Any]]
    #expect(env?["K"]?["kind"] as? String == "secret" && env?["K"]?["set"] as? Bool == false)
    var unknownTransport = remote
    unknownTransport["transport"] = "websocket"
    #expect(
      ConnectorDraft(name: "d", description: nil, server: try server(unknownTransport)).transport == .streamableHttp)
  }

  @Test func theKindOfAValueCarriesOverOnlyATypedSecret() {
    var entry = ConnectorEntry(name: "K", kind: .plain, text: "abc")
    entry.setKind(.env)
    #expect(entry.kind == .env && entry.text.isEmpty)
    entry.setKind(.secret)
    entry.text = "pw"
    entry.setKind(.secret)
    #expect(entry.text == "pw")
    entry.setKind(.plain)
    #expect(entry.text.isEmpty)
  }

  @Test func aClientSecretGoesWithItsClientIDAndIsLeftOutWhereNoneIsKeptOrTyped() throws {
    var draft = ConnectorDraft(name: "docs", description: nil, server: try server(remote))
    func oauth() throws -> [String: Any]? { try encoded(draft.serverInput)["oauth"] as? [String: Any] }
    draft.clientSecret.clear()
    #expect(try oauth()?["client_id"] as? String == "app" && oauth()?["client_secret"] == nil)
    draft.clientSecret.text = "sh"
    #expect((try oauth()?["client_secret"] as? [String: Any])?["value"] as? String == "sh")
    // Without a client id the secret is dropped, so one the connector held is removed.
    draft.clientId = ""
    #expect(try oauth()?.isEmpty == true)
  }

  @Test func aParsedServerIsCreatedAsWrittenWithItsSecretsNotSet() throws {
    let input = try #require(ConnectorDraft.serverInput(of: try server(remote)))
    let sent = try encoded(input)
    #expect((sent["headers"] as? [String: [String: Any]])?["Authorization"]?["set"] as? Bool == false)
    #expect((sent["oauth"] as? [String: Any])?["client_id"] as? String == "app")
    #expect((sent["oauth"] as? [String: Any])?["client_secret"] == nil)
    #expect(ConnectorDraft.serverInput(of: try server(["type": "socket"])) == nil)
    // A local server's arguments stay as they are, and a secret it names is not kept.
    let localSent = try #require(ConnectorDraft.serverInput(of: try server(local)))
    let sentLocal = try encoded(localSent)
    #expect(sentLocal["args"] as? [String] == ["-y", "", "two words"])
    #expect(sentLocal["cwd"] as? String == "/srv")
    let env = sentLocal["env"] as? [String: [String: Any]]
    #expect(env?["TOKEN"]?["set"] as? Bool == false && env?["LEVEL"]?["text"] as? String == "info")
  }
}

struct ConnectorEditTests {
  @Test func theEditorFollowsTheConnectorUntilTheFirstEditThenSavesWithTheRevisionItStartedFrom() throws {
    var edit = ConnectorEdit()
    let held = try connector(server: local, revision: 3)
    #expect(edit.draft(editing: held).command == "npx")
    let moved = try connector(server: F.merged(local, ["command": "uvx"]), revision: 4)
    #expect(edit.draft(editing: moved).command == "uvx")
    edit.change(editing: moved) { $0.description = "" }
    guard case .updateConnector(let update)? = edit.save(editing: moved) else {
      Issue.record("no update")
      return
    }
    #expect(update.baseRevision == 4)
    #expect(update.description == .null)
    // A change made elsewhere since holds the save and offers Reload.
    let again = try connector(server: local, revision: 5)
    #expect(edit.changedElsewhere(editing: again, saving: false))
    #expect(!edit.changedElsewhere(editing: again, saving: true))
    #expect(edit.save(editing: again) == nil)
    edit.reload()
    #expect(edit.draft(editing: again).command == "npx")
  }

  @Test func aNewConnectorIsCreatedOnlyOnceItHasNoProblem() {
    var edit = ConnectorEdit()
    #expect(edit.save(editing: nil) == nil)
    edit.change(editing: nil) {
      $0.name = "files"
      $0.command = "npx"
    }
    guard case .createConnector(let create)? = edit.save(editing: nil) else {
      Issue.record("no create")
      return
    }
    #expect(create.name == "files" && create.description == nil)
  }

  @Test func aDescriptionTypedIsSentAsTheDescription() throws {
    var edit = ConnectorEdit()
    let held = try connector(server: local, revision: 1)
    edit.change(editing: held) { $0.description = "Files" }
    guard case .updateConnector(let update)? = edit.save(editing: held) else {
      Issue.record("no update")
      return
    }
    #expect(update.description == .value("Files") && update.extension == "c1")
  }

  @Test func aSaveTheDaemonRefusedAsChangedHoldsSaveEvenWhileOneIsOutUntilReload() throws {
    var edit = ConnectorEdit()
    let held = try connector(server: local, revision: 3)
    edit.change(editing: held) { $0.command = "uvx" }
    edit.refused = true
    #expect(edit.changedElsewhere(editing: held, saving: true))
    #expect(edit.save(editing: held) == nil)
    edit.reload()
    #expect(!edit.changedElsewhere(editing: held, saving: false))
    #expect(edit.draft(editing: held).command == "npx")
  }

  @Test func aConnectorCopiedFromAnAccountStartsFilledInAndIsCreatedFromIt() throws {
    let started = ConnectorDraft(name: "files", description: nil, server: try server(local))
    var edit = ConnectorEdit(started: started)
    #expect(edit.draft(editing: nil).command == "npx")
    guard case .createConnector(let create)? = edit.save(editing: nil) else {
      Issue.record("no create")
      return
    }
    #expect(create.name == "files")
    edit.change(editing: nil) { $0.name = "" }
    #expect(edit.save(editing: nil) == nil)
  }

  @Test func onlyConnectorChangedKeepsTheEdits() {
    #expect(ConnectorEdit.isChangedElsewhere(.daemon(DaemonError(code: "connector_changed", params: [:], message: ""))))
    #expect(!ConnectorEdit.isChangedElsewhere(.connectionLost))
  }
}

struct McpJsonImportTests {
  private func parsed(_ name: String, server: F.Fields?, skip: F.Fields? = nil) throws
    -> ControlOutput.ParsedMcpServer
  {
    var fields: F.Fields = ["name": name]
    if let server { fields["server"] = server }
    if let skip { fields["skip"] = skip }
    return try JSONDecoder().decode(
      ControlOutput.ParsedMcpServer.self, from: JSONSerialization.data(withJSONObject: fields))
  }

  @Test func everyServerThatCanBeCreatedIsChosenAndAnyOtherIsSkippedSayingWhy() throws {
    let servers = [
      try parsed("files", server: local),
      try parsed("docs", server: remote, skip: ["reason": "name_taken"]),
      try parsed("socket", server: ["type": "socket"]),
      try parsed("odd", server: local, skip: ["reason": "invalid_field", "field": "timeout"]),
    ]
    #expect(McpJsonImport.initiallyChosen(servers) == ["files"])
    #expect(McpJsonImport.picked(servers, chosen: ["files", "docs"]).map(\.name) == ["files"])
    #expect(McpJsonImport.skipKey(servers[1].skip).key == "settings.extensions.mcpJson.skip.name_taken")
    #expect(McpJsonImport.skipKey(servers[2].skip).key == "settings.extensions.mcpJson.skip.unsupported_transport")
    #expect(McpJsonImport.skipKey(servers[3].skip) == ("settings.extensions.mcpJson.skip.fieldNamed", "timeout"))
  }

  @Test func aReasonThisBuildDoesNotKnowReadsAsAFormALaunchCannotGiveAndOnlyInvalidJSONIsSaidUnderTheField() throws {
    let newer = try parsed("odd", server: local, skip: ["reason": "quota_exceeded"])
    #expect(McpJsonImport.skipKey(newer.skip).key == "settings.extensions.mcpJson.skip.unsupported_transport")
    #expect(!McpJsonImport.creatable(newer))
    let refused = { (code: String) in RequestError.daemon(DaemonError(code: code, message: "")) }
    #expect(McpJsonImport.isInvalid(refused("mcp_json_invalid")))
    #expect(!McpJsonImport.isInvalid(refused("path_not_absolute")))
    #expect(!McpJsonImport.isInvalid(.connectionLost))
  }

  /// A daemon that creates every connector but those named in `refused`, which it refuses as taken.
  @MainActor
  private func daemon(refusing refused: Set<String>) async -> (DeviceClient, ScriptedLink) {
    await connectedDaemon { request, connection in
      guard let id = request.id, case .createConnector(let create) = request.body else { return }
      if refused.contains(create.name) {
        connection.deliver(F.error(id: id, code: "extension_name_taken", message: "taken"))
      } else {
        connection.deliver(
          F.frame([
            "type": "connector_created", "id": id,
            "extension": [
              "id": create.name, "kind": "connector", "origin": "created", "name": create.name,
              "skills": [F.Fields](), "auto_update": false, "enabled": true, "created_at": 0, "current_version": "",
              "versions": [F.Fields](), "connector": local,
            ] as F.Fields,
          ]))
      }
    }
  }

  @MainActor
  @Test func theChosenServersAreCreatedOneAfterAnotherAsWrittenWithTheirSecretsNotSet() async throws {
    let (client, link) = await daemon(refusing: [])
    let servers = [try parsed("files", server: local), try parsed("docs", server: remote)]
    let outcome = await McpJsonImport.create(servers, client: client)
    #expect(outcome.created == 2 && outcome.failure == nil)
    let sent = link.current?.sent.compactMap { request -> ControlInput.RequestBody.CreateConnector? in
      if case .createConnector(let create) = request.body { return create }
      return nil
    }
    #expect(sent?.map(\.name) == ["files", "docs"])
    let first = try encoded(try #require(sent?.first).server)
    #expect((first["env"] as? [String: [String: Any]])?["TOKEN"]?["set"] as? Bool == false)
    client.stop()
  }

  @MainActor
  @Test func aRefusalStopsTheCreatingThereSayingHowManyWereCreatedBefore() async throws {
    let (client, link) = await daemon(refusing: ["docs"])
    let servers = [
      try parsed("files", server: local), try parsed("docs", server: remote), try parsed("later", server: local),
    ]
    let outcome = await McpJsonImport.create(servers, client: client)
    #expect(outcome.created == 1)
    #expect(outcome.failure == .daemon(DaemonError(code: "extension_name_taken", message: "taken")))
    #expect(link.current?.sent.filter { $0.body.tag == "create_connector" }.count == 2)
    client.stop()
  }
}

@Suite struct ImportConnectorsTests {
  @Test func theConnectorsAreAPartImportedByDefaultAndAnInvalidOneMarksIt() throws {
    let inspection = try C.inspection(
      workspaces: [C.workspace("Work", projects: [])],
      connectors: [C.connector("docs"), C.connector("bad", status: "invalid")])
    var review = ImportReviewState(inspection)
    #expect(review.carriedParts == [.workspaces, .connectors])
    #expect(review.importedParts.contains(.connectors))
    #expect(review.connectorsNeedAttention)
    #expect(
      !ImportReviewState(try C.inspection(connectors: [C.connector("docs"), C.connector("old", status: "existing")]))
        .connectorsNeedAttention)
    #expect(review.request(document: .null, importId: "t").applyConnectors == true)
    review.checked[.connectors] = false
    #expect(review.request(document: .null, importId: "t").applyConnectors == nil)
    review.checked[.workspaces] = false
    #expect(review.nothingToImport)
  }

  @Test func aFileOfConnectorsAloneImportsThemAndAnEmptyListCarriesNone() throws {
    let alone = ImportReviewState(try C.inspection(connectors: [C.connector("docs")]))
    #expect(alone.carriedParts == [.connectors])
    #expect(!alone.nothingToImport)
    let empty = ImportReviewState(try C.inspection(connectors: []))
    #expect(empty.carriedParts == [.workspaces])
  }

  @Test func aConnectorsProgressIsListed() throws {
    var progress = ImportProgress()
    let event: ControlOutput.Event.ConfigurationImportProgress = try decoded([
      "import_id": "tok", "item": ["kind": "connector", "connector": 1] as F.Fields, "state": "done",
    ])
    progress.apply(event)
    #expect(progress.states[.connector(1)] == .done)
    #expect(progress.count == (1, 1))
  }

  @Test func anExportCarriesTheConnectorsOnlyWhenAsked() {
    var choices = ConfigurationExportChoices()
    choices.workspaces = .none
    #expect(choices.nothing)
    choices.includeConnectors = true
    #expect(!choices.nothing)
    #expect(choices.request(workspaceProjects: nil).includeConnectors == true)
    choices.includeConnectors = false
    #expect(choices.request(workspaceProjects: nil).includeConnectors == nil)
  }
}
