import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

/// The rows as the request sheet gives them, an agent by its label in the store.
@MainActor
private func requestRows(
  _ request: ControlOutput.Event.SessionRequest, store: DeviceStore, _ words: RequestSentence.Words
) -> [ExtensionRequests.Row] {
  ExtensionRequests.rows(request, store: store, words) { store.provider($0)?.label ?? $0 }
}

private typealias F = ProtocolFixtures

/// A `session_request` of an extension action, as a current daemon sends it, with `asked` as its `extension`.
private func request(_ action: String, _ asked: F.Fields?) throws -> ControlOutput.Event.SessionRequest {
  var fields: F.Fields = [
    "type": "session_request", "request_id": "r", "session": "s1", "action": action, "kind": "hub", "workspace": "c1",
    "project": NSNull(), "agent": "claude", "target": NSNull(), "owner": NSNull(), "reopened_owners": [String](),
    "account": NSNull(), "conversation": NSNull(), "branches": [String](), "compatibility": F.Fields(),
    "requested_at": 0,
  ]
  if let asked { fields["extension"] = asked }
  let event = try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.frame(fields).utf8))
  guard case .sessionRequest(let value) = event else { throw CancellationError() }
  return value
}

/// Words every message as its key and arguments, so the sentence's structure shows.
private let words = RequestSentence.Words(
  shared: { key, arguments in "\(key)[\(arguments.map { "\($0)" }.joined(separator: "|"))]" },
  app: { key, arguments in "app:\(key)[\(arguments.map { "\($0)" }.joined(separator: "|"))]" })

private let requester = "dialog.sessionRequest.requester.hub[Plan]"

@MainActor
@Suite struct ExtensionRequestsTests {
  private func store() throws -> DeviceStore {
    let store = DeviceStore()
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(
            workspaces: [F.workspace(id: "c1", name: "Work")],
            sessions: [F.session(id: "s1", workspace: "c1", title: "Plan")],
            providers: [F.provider(id: "claude", label: "Claude Code")]
          ).utf8)))
    return store
  }

  @Test func everyExtensionActionIsOneAndIsOfferedOnlyWithWhatItNeeds() throws {
    let rules = [["session_kinds": "both"] as F.Fields]
    let local = ["type": "local", "command": "npx", "args": [String](), "env": F.Fields()] as F.Fields
    let complete: [String: F.Fields] = [
      "add_extension_marketplace": ["source": "owner/repo"],
      "remove_extension_marketplace": ["marketplace": "m1"],
      "install_marketplace_plugin": ["marketplace": "m1", "plugin": "lint", "rules": rules],
      "import_extension": ["source": "/srv/pkg", "rules": rules],
      "install_extension_update": ["extension": "e1"],
      "set_extension_auto_update": ["extension": "e1", "auto_update": false],
      "set_extension_enabled": ["extension": "e1", "enabled": false],
      "delete_extension": ["extension": "e1"],
      "set_extension_rules": ["extension": "e1", "rules": rules],
      "create_connector": ["name": "docs", "connector": local, "rules": rules],
      "update_connector": ["extension": "c1", "new_name": "files"],
      "sign_in_connector": ["extension": "c1", "name": "Docs", "kind": "connector"],
      "update_plugin_server": ["extension": "p1", "server": "docs", "plugin_server": ["variables": F.Fields()]],
    ]
    for (action, asked) in complete {
      let whole = try request(action, asked)
      #expect(ExtensionRequests.isExtensionAction(whole.action), "\(action)")
      #expect(PromptStore.isOffered(whole), "\(action)")
      #expect(!PromptStore.isOffered(try request(action, nil)), "\(action)")
      #expect(!PromptStore.isOffered(try request(action, [:])), "\(action)")
    }
    #expect(!ExtensionRequests.isExtensionAction(try request("start", nil).action))
  }

  @Test func aRequestMissingOneOfItsFieldsOrHoldingOneThisBuildCannotShowIsNotOffered() throws {
    let rules = [["session_kinds": "hub"] as F.Fields]
    let newer = [["session_kinds": "future"] as F.Fields]
    let local = ["type": "local", "command": "npx", "args": [String](), "env": F.Fields()] as F.Fields
    func offered(_ action: String, _ asked: F.Fields) throws -> Bool {
      PromptStore.isOffered(try request(action, asked))
    }
    #expect(try !offered("add_extension_marketplace", ["source": ""]))
    #expect(try !offered("install_marketplace_plugin", ["marketplace": "m1", "rules": rules]))
    #expect(try !offered("install_marketplace_plugin", ["marketplace": "m1", "plugin": "lint"]))
    #expect(try !offered("install_marketplace_plugin", ["marketplace": "m1", "plugin": "lint", "rules": newer]))
    #expect(try !offered("import_extension", ["source": "/srv/pkg", "rules": newer]))
    #expect(try !offered("set_extension_auto_update", ["extension": "e1"]))
    #expect(try !offered("set_extension_enabled", ["extension": "e1"]))
    #expect(try !offered("set_extension_rules", ["extension": "e1"]))
    #expect(try offered("set_extension_rules", ["extension": "e1", "rules": [F.Fields]()]))
    #expect(try !offered("create_connector", ["name": "docs", "rules": rules]))
    #expect(try !offered("create_connector", ["connector": local, "rules": rules]))
    #expect(try !offered("create_connector", ["name": "docs", "connector": local]))
    for server in [
      ["type": "stdio"] as F.Fields,
      ["type": "remote", "url": "https://x.example", "transport": "websocket", "headers": F.Fields()],
      ["type": "local", "command": "npx", "args": [String](), "env": ["A": ["kind": "vault"] as F.Fields]],
      [
        "type": "remote", "url": "https://x.example", "transport": "sse",
        "headers": ["A": ["kind": "vault"] as F.Fields],
      ],
    ] {
      #expect(try !offered("create_connector", ["name": "docs", "connector": server, "rules": rules]))
      #expect(try !offered("update_connector", ["extension": "c1", "connector": server]))
    }
  }

  @Test func anOAuthRequestMustIdentifyTheConnectorOrPluginServer() throws {
    let plugin: F.Fields = ["extension": "p1", "name": "Kit", "kind": "plugin"]
    let connector: F.Fields = ["extension": "c1", "name": "Docs", "kind": "connector"]
    #expect(!PromptStore.isOffered(try request("sign_in_connector", plugin)))
    #expect(
      !PromptStore.isOffered(try request("sign_in_connector", connector.merging(["server": "docs"]) { _, new in new })))
    let asked = try request("sign_in_connector", plugin.merging(["server": "docs"]) { _, new in new })
    #expect(PromptStore.isOffered(asked))
    #expect(
      ExtensionRequests.question(asked, store: try store(), words)
        == "dialog.sessionRequest.question.signInConnector[\(requester)|docs]")
  }

  @Test func aChangeOfAConnectorIsOfferedOnlyWhereItChangesSomething() throws {
    func offered(_ asked: F.Fields) throws -> Bool { PromptStore.isOffered(try request("update_connector", asked)) }
    #expect(try !offered(["extension": "c1"]))
    #expect(try !offered(["extension": "c1", "new_name": "", "description_cleared": false]))
    #expect(try offered(["extension": "c1", "description": ""]))
    #expect(try offered(["extension": "c1", "description_cleared": true]))
    #expect(
      try offered([
        "extension": "c1",
        "connector": ["type": "local", "command": "npx", "args": [String](), "env": F.Fields()] as F.Fields,
      ]))
  }

  @Test func theSentenceNamesWhoAsksAndWhatWithoutAssumingASessionStartOrBranches() throws {
    let store = try store()
    #expect(
      ExtensionRequests.question(
        try request("add_extension_marketplace", ["source": "owner/repo"]), store: store, words)
        == "dialog.sessionRequest.question.addMarketplace[\(requester)]")
    #expect(
      ExtensionRequests.question(
        try request(
          "install_marketplace_plugin",
          ["plugin": "lint", "name": "Linter", "marketplace": "m1", "marketplace_name": "Team tools"]), store: store,
        words)
        == "dialog.sessionRequest.question.installPlugin[\(requester)|Linter|Team tools]")
    #expect(
      ExtensionRequests.question(
        try request("remove_extension_marketplace", ["marketplace": "m1"]), store: store, words)
        == "dialog.sessionRequest.question.removeMarketplace[\(requester)|m1]")
    #expect(
      ExtensionRequests.question(
        try request("delete_extension", ["extension": "e1", "name": "notes", "kind": "skill"]), store: store, words)
        == "dialog.sessionRequest.question.deleteExtension.skill[\(requester)|notes]")
    #expect(
      ExtensionRequests.question(
        try request("create_connector", ["name": "docs"]), store: store, words)
        == "dialog.sessionRequest.question.createConnector[\(requester)|docs]")
  }

  @Test func turningAPackageOrOneOfItsPartsOnOrOffIsWordedByWhichAndByTheSwitch() throws {
    let store = try store()
    func question(_ asked: F.Fields) throws -> String {
      ExtensionRequests.question(try request("set_extension_enabled", asked), store: store, words)
    }
    #expect(
      try question(["extension": "e1", "name": "tools", "enabled": true])
        == "dialog.sessionRequest.question.enableExtension[\(requester)|tools]")
    #expect(
      try question(["extension": "e1", "name": "tools", "kind": "plugin", "enabled": false])
        == "dialog.sessionRequest.question.disableExtension.plugin[\(requester)|tools]")
    #expect(
      try question(["extension": "e1", "name": "tools", "skill": "review", "enabled": true])
        == "dialog.sessionRequest.question.enableExtension.pluginSkill[\(requester)|review|tools]")
    #expect(
      try question(["extension": "e1", "name": "tools", "server": "db", "enabled": false])
        == "dialog.sessionRequest.question.disableExtension.pluginServer[\(requester)|db|tools]")
  }

  @Test func theTitleAndTheConfirmButtonFollowTheActionAndTheSwitch() throws {
    let on = try request("set_extension_auto_update", ["auto_update": true])
    let off = try request("set_extension_auto_update", ["auto_update": false])
    #expect(ExtensionRequests.titleKey(on) == "dialog.sessionRequest.enableAutoUpdate.title")
    #expect(ExtensionRequests.confirmKey(off) == "dialog.sessionRequest.disableAutoUpdate.confirm")
    let connector = try request("set_extension_enabled", ["kind": "connector", "enabled": true])
    #expect(ExtensionRequests.titleKey(connector) == "dialog.sessionRequest.enableExtension.title.connector")
    let server = try request("set_extension_enabled", ["server": "db", "enabled": false])
    #expect(ExtensionRequests.titleKey(server) == "dialog.sessionRequest.disableExtension.title.pluginServer")
    let plugin = try request("delete_extension", ["kind": "plugin"])
    #expect(ExtensionRequests.titleKey(plugin) == "dialog.sessionRequest.deleteExtension.title.plugin")
    #expect(ExtensionRequests.confirmKey(plugin) == "dialog.sessionRequest.deleteExtension.confirm")
    #expect(ExtensionRequests.isDestructive(plugin.action))
    #expect(!ExtensionRequests.isDestructive(on.action))
  }

  @Test func theRowsShowWhatTheCallCarriesAndAConnectorsServerWithSecretsOnlyAsSetOrNot() throws {
    let store = try store()
    let add = try request("add_extension_marketplace", ["source": "owner/repo", "format": "claude"])
    #expect(
      requestRows(add, store: store, words) == [
        .init("settings.extensions.marketplace.add.sourceLabel[]", "owner/repo", isCode: true),
        .init("settings.extensions.marketplace.add.formatLabel[]", "Claude Code"),
      ])
    let detect = try request("add_extension_marketplace", ["source": "owner/repo"])
    #expect(
      requestRows(detect, store: store, words).last?.value
        == "settings.extensions.marketplace.format.detect[]")

    let create = try request(
      "create_connector",
      [
        "name": "docs", "description": "Docs search",
        "connector": [
          "type": "remote", "url": "https://docs.example.com/mcp", "transport": "sse",
          "headers": ["Authorization": ["kind": "secret", "set": false] as F.Fields],
        ] as F.Fields,
      ])
    #expect(
      requestRows(create, store: store, words) == [
        .init("dialog.sessionRequest.extension.description[]", "Docs search"),
        .init("dialog.sessionRequest.extension.url[]", "https://docs.example.com/mcp", isCode: true),
        .init("dialog.sessionRequest.extension.transport[]", "dialog.sessionRequest.extension.transport.sse[]"),
        .init(
          "dialog.sessionRequest.extension.headers[]",
          "dialog.sessionRequest.extension.entry[Authorization|dialog.sessionRequest.extension.value.secretNotSet[]]"),
      ])

    let local = try request(
      "update_connector",
      [
        "extension": "c9", "new_name": "files",
        "connector": [
          "type": "local", "command": "npx", "args": ["serve", "--all"], "env": [String: String](), "cwd": "/srv",
        ] as F.Fields,
      ])
    #expect(
      requestRows(local, store: store, words) == [
        .init("dialog.sessionRequest.extension.newName[]", "files"),
        .init("dialog.sessionRequest.extension.command[]", "npx serve --all", isCode: true),
        .init("dialog.sessionRequest.extension.workingDirectory[]", "/srv", isCode: true),
      ])
  }

  @Test func aPluginServersChangeIsOfferedWithWhatItGivesAndShowsEachMapWholeAndTheSignIn() throws {
    let store = try store()
    #expect(!PromptStore.isOffered(try request("update_plugin_server", ["extension": "p1", "server": "docs"])))
    #expect(
      !PromptStore.isOffered(
        try request(
          "update_plugin_server",
          ["extension": "p1", "server": "docs", "plugin_server": ["env": ["A": ["kind": "vault"] as F.Fields]]])))
    let change = try request(
      "update_plugin_server",
      [
        "extension": "p1", "name": "tools", "server": "docs",
        "plugin_server": [
          "variables": ["ROOT": ["kind": "plain", "text": "/srv"] as F.Fields] as F.Fields, "headers": F.Fields(),
          "oauth_off": true,
        ] as F.Fields,
      ])
    #expect(ExtensionRequests.titleKey(change) == "dialog.sessionRequest.updatePluginServer.title")
    let rows = requestRows(change, store: store, words)
    #expect(
      rows.map(\.label) == [
        "settings.extensions.pluginServer.variables[]", "dialog.sessionRequest.extension.headers[]",
        "settings.extensions.connector.oauth.title[]",
      ])
    #expect(rows[0].value.contains("ROOT"))
    #expect(rows[1].value == "dialog.sessionRequest.extension.valuesTakenBack[]")
    #expect(rows[2].value == "dialog.sessionRequest.extension.oauth.off[]")
  }

  @Test func aConnectorIsWordedAsOneInTheTitleAndInEveryQuestionAboutIt() throws {
    let store = try store()
    #expect(
      ExtensionRequests.titleKey(try request("delete_extension", ["extension": "c1", "kind": "connector"]))
        == "dialog.sessionRequest.deleteExtension.title.connector")
    for (action, key) in [
      ("delete_extension", "deleteExtension"), ("set_extension_rules", "extensionRules"),
      ("set_extension_enabled", "enableExtension"),
    ] {
      let asked = try request(action, ["extension": "c1", "name": "docs", "kind": "connector", "enabled": true])
      #expect(
        ExtensionRequests.question(asked, store: store, words)
          == "dialog.sessionRequest.question.\(key).connector[\(requester)|docs]", "\(action)")
    }
    let off = try request(
      "set_extension_enabled", ["extension": "c1", "name": "docs", "kind": "connector", "enabled": false])
    #expect(
      ExtensionRequests.question(off, store: store, words)
        == "dialog.sessionRequest.question.disableExtension.connector[\(requester)|docs]")
  }

  @Test func aChangeThatReplacesARemoteServerWithOneWithNoSignInSaysTheSignInIsOff() throws {
    let store = try store()
    func server(oauth: F.Fields?) -> F.Fields {
      var server: F.Fields = [
        "type": "remote", "url": "https://docs.example.com/mcp", "transport": "streamable_http", "headers": F.Fields(),
      ]
      if let oauth { server["oauth"] = oauth }
      return server
    }
    let signIn = requestRows(
      try request("update_connector", ["extension": "c1", "connector": server(oauth: nil)]), store: store, words
    ).last
    #expect(
      signIn
        == .init("settings.extensions.connector.oauth.title[]", "dialog.sessionRequest.extension.oauth.off[]"))
    // A new connector has no sign-in to turn off.
    let created = requestRows(
      try request("create_connector", ["name": "docs", "connector": server(oauth: nil)]), store: store, words)
    #expect(!created.contains { $0.label == "settings.extensions.connector.oauth.title[]" })
    let on = requestRows(
      try request("update_connector", ["extension": "c1", "connector": server(oauth: ["client_id": "app"])]),
      store: store, words)
    #expect(
      on.suffix(2) == [
        .init("settings.extensions.connector.oauth.title[]", "dialog.sessionRequest.extension.oauth.on[]"),
        .init("settings.extensions.connector.oauth.clientId[]", "app", isCode: true),
      ])
    // A client registered at each sign-in says so; a client secret reads only as set or not.
    let registered = requestRows(
      try request("create_connector", ["name": "docs", "connector": server(oauth: F.Fields())]), store: store, words)
    #expect(
      registered.last
        == .init(
          "settings.extensions.connector.oauth.clientId[]",
          "settings.extensions.connector.oauth.clientIdPlaceholder[]"))
    let setSecret: F.Fields = ["kind": "secret", "set": true]
    let secret = requestRows(
      try request(
        "create_connector",
        ["name": "docs", "connector": server(oauth: ["client_id": "app", "client_secret": setSecret])]),
      store: store, words)
    #expect(
      secret.last
        == .init(
          "settings.extensions.connector.oauth.clientSecret[]", "dialog.sessionRequest.extension.value.secretSet[]"))
  }

  @Test func anEnvironmentVariablesAndAHeadersNameAndValueAreIsolatedInTheirOwnDirection() throws {
    let store = try store()
    let isolating = RequestSentence.Words(
      shared: words.shared, app: words.app, isolate: { "<\($0)>" })
    let local = try request(
      "create_connector",
      [
        "name": "docs",
        "connector": [
          "type": "local", "command": "run", "args": [String](),
          "env": [
            "TOKEN": ["kind": "plain", "text": "a b"] as F.Fields,
            "HOME": ["kind": "env", "text": "${HOME}"] as F.Fields,
          ],
        ] as F.Fields,
      ])
    #expect(
      requestRows(local, store: store, isolating).last?.value
        == "dialog.sessionRequest.extension.entry[<HOME>|dialog.sessionRequest.extension.value.env[<${HOME}>]]\n"
        + "dialog.sessionRequest.extension.entry[<TOKEN>|<a b>]")
  }

  @Test func aChangeThatReachesSessionsSaysSoAndAMarketplaceRemovalSaysWhatStays() throws {
    #expect(ExtensionRequests.reachesSessions(try request("install_marketplace_plugin", [:])))
    #expect(!ExtensionRequests.reachesSessions(try request("add_extension_marketplace", [:])))
    #expect(
      ExtensionRequests.note(try request("remove_extension_marketplace", [:]), words)
        == "settings.extensions.marketplace.remove.message[]")
    #expect(
      ExtensionRequests.note(try request("set_extension_auto_update", ["auto_update": false]), words)
        == "dialog.sessionRequest.extension.autoUpdateOffNote[]")
    #expect(ExtensionRequests.note(try request("delete_extension", [:]), words) == nil)
  }

  @Test func theAnswerOfAnExtensionRequestIsThePlainApproveOrRefuse() throws {
    let asked = try request("delete_extension", ["extension": "e1"])
    #expect(RequestForms.answer(asked, approve: true, edits: nil) == PromptFailures.answer(asked, approve: true))
    #expect(RequestForms.answer(asked, approve: false, edits: nil) == PromptFailures.answer(asked, approve: false))
  }

  @Test func theRulesAChangeGivesAreListedAndNewRulesStandBesideTheCurrentOnes() throws {
    let store = try store()
    let rules = [
      ["session_kinds": "both"] as F.Fields,
      ["session_kinds": "project", "workspace_ids": ["c1"], "agents": ["claude"]] as F.Fields,
    ]
    let install = try request("install_marketplace_plugin", ["marketplace": "m1", "plugin": "lint", "rules": rules])
    #expect(
      requestRows(install, store: store, words) == [
        .init(
          "dialog.sessionRequest.extension.rules[]",
          "settings.extensions.rule.sessions.both[] · settings.extensions.rule.workspace.every[] · "
            + "settings.extensions.rule.agents.every[]\n"
            + "settings.extensions.rule.sessions.project[] · Work · Claude Code")
      ])
    let none = try request("import_extension", ["source": "/srv/pkg", "rules": [F.Fields]()])
    #expect(
      requestRows(none, store: store, words).last
        == .init("dialog.sessionRequest.extension.rules[]", "settings.extensions.rules.reachesNone[]"))
    let replace = try request("set_extension_rules", ["extension": "e1", "kind": "skill", "rules": [F.Fields]()])
    let rows = ExtensionRequests.rows(replace, store: store, words) { "<\($0)>" }
    #expect(
      rows.map(\.label).suffix(2) == [
        "dialog.sessionRequest.extension.currentRules[]", "dialog.sessionRequest.extension.newRules[]",
      ])
    #expect(rows.suffix(2).first?.currentRulesOf == "e1")
  }
}
