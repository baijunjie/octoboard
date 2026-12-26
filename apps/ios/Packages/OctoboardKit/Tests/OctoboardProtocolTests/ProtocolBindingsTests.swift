import Foundation
import Testing

@testable import OctoboardProtocol

/// The fixture `name` (a path under `Fixtures/`, without `.json`).
private func fixture(_ name: String) throws -> Data {
  let url = try #require(Bundle.module.url(forResource: "Fixtures/\(name)", withExtension: "json"))
  return try Data(contentsOf: url)
}

private func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
  try JSONDecoder().decode(type, from: fixture(name))
}

/// `value` encoded and parsed back as a JSON object, to look at the keys written.
private func encodedObject<T: Encodable>(_ value: T) throws -> [String: Any] {
  try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
}

@Suite struct ControlOutputTests {
  @Test func helloStatesTheGenerationTheBindingsWereGeneratedFor() throws {
    guard case .hello(let hello) = try decode(ControlOutput.Event.self, "control-output/hello") else {
      Issue.record("not a hello")
      return
    }
    #expect(hello.generation == ProtocolGeneration.current)
    #expect(hello.daemonVersion == "1.0.0")
  }

  @Test func aSessionRecordDecodesIgnoringAFieldItDoesNotKnow() throws {
    guard case .sessionUpserted(let event) = try decode(ControlOutput.Event.self, "control-output/session-upserted")
    else {
      Issue.record("not a session_upserted")
      return
    }
    let session = event.session
    #expect(session.id == "s-7f3a")
    #expect(session.status == .working)
    #expect(session.colour == .teal)
    #expect(session.boundTo == nil)
    #expect(session.endedAt == nil)
    #expect(Date(epochMilliseconds: session.startedAt).epochMilliseconds == 1_763_596_800_000)
    #expect(session.statusChangedAt == 1_763_596_900_000)
    #expect(session.compatibility == ["codex": true])
    #expect(session.holderLink == .pending)
    #expect(session.sendMode == .whenIdle)
    // `model` is tri-state in the record too: null leaves the choice to the agent, absent inherits.
    #expect(session.model == .null)
    #expect(session.effort == .absent)
  }

  @Test func aSnapshotDecodesItsSessionOriginAndProviderCapabilities() throws {
    guard case .snapshot(let snapshot) = try decode(ControlOutput.Event.self, "control-output/snapshot") else {
      Issue.record("not a snapshot")
      return
    }
    #expect(snapshot.sessions.first?.sendMode == .now)
    #expect(snapshot.sessions.first?.origin == .session)
    #expect(snapshot.sessions.first?.workspaceId == "c-1")
    #expect(snapshot.sessions.first?.statusChangedAt == 1_763_596_800_000)
    let provider = try #require(snapshot.providers.first)
    #expect(provider.capabilities.ownedAccounts && provider.capabilities.loginFlow)
    #expect(provider.nativeMemory == .absent)
    #expect(!provider.capabilities.messageImages && !provider.capabilities.slashCommands)
    #expect(provider.capabilities.skillMention == nil)
    #expect(!provider.capabilities.overridesAccountMcpServers && !provider.capabilities.connectorCwd)
    #expect(provider.capabilities.extensions.skills == .unsupported)
    #expect(provider.capabilities.extensions.pluginAgents == .unsupported)
    #expect(provider.capabilities.extensions.pluginCommands == .unsupported)
    #expect(!provider.marketplaceFormat)
    #expect(!snapshot.host.application && snapshot.host.exportProjects)
    #expect(!snapshot.settings.memoryEnabled && !snapshot.settings.autoApproveExtensionChanges)
    #expect(snapshot.remoteAccess?.browserState == .off)
  }

  @Test func skippedItemsDecodeWithAndWithoutSources() throws {
    let items = try JSONDecoder().decode(
      [ControlOutput.SkippedItem].self,
      from: Data(
        """
        [
          {"kind":"skill","name":"commit","reason":"name_repeated"},
          {"kind":"skill","name":"commit","reason":"name_repeated",
           "source":{"place":"project","agent":"codex","plugin":"tools"},"kept":{"place":"library"}},
          {"kind":"skill","name":"commit","reason":"name_taken","source":{"place":"future"}}
        ]
        """.utf8))
    #expect(items[0].source == nil && items[0].kept == nil)
    let old = try encodedObject(items[0])
    #expect(old["source"] == nil && old["kept"] == nil)
    #expect(items[1].source == .init(place: .project, agent: "codex", plugin: "tools"))
    #expect(items[1].kept == .init(place: .library))
    #expect(items[2].source?.place == .unrecognized("future"))
    #expect(items[2].kept == nil)
    let roundTrip = try JSONDecoder().decode([ControlOutput.SkippedItem].self, from: JSONEncoder().encode(items))
    #expect(roundTrip == items)
  }

  @Test func theFieldsAndValuesGenerationSixAddedAreReadWithTheirMeaning() throws {
    var fields = try #require(
      JSONSerialization.jsonObject(with: fixture("control-output/snapshot")) as? [String: Any])
    var providers = try #require(fields["providers"] as? [[String: Any]])
    var capabilities = try #require(providers[0]["capabilities"] as? [String: Any])
    capabilities["skill_mention"] = ["prefix": "$", "anywhere": true]
    capabilities["extensions"] = [
      "skills": "native", "plugin_mcp_servers": "fallback", "plugins": "from_the_future",
      "plugin_agents": "native", "plugin_commands": "unsupported",
    ]
    capabilities["overrides_account_mcp_servers"] = true
    capabilities["connector_cwd"] = true
    providers[0]["capabilities"] = capabilities
    providers[0]["marketplace_format"] = true
    fields["providers"] = providers
    var settings = try #require(fields["settings"] as? [String: Any])
    settings["auto_approve_extension_changes"] = true
    fields["settings"] = settings
    let event = try JSONDecoder().decode(
      ControlOutput.Event.self, from: JSONSerialization.data(withJSONObject: fields))
    guard case .snapshot(let snapshot) = event else {
      Issue.record("not a snapshot")
      return
    }
    let provider = try #require(snapshot.providers.first)
    #expect(provider.capabilities.skillMention == .init(prefix: "$", anywhere: true))
    #expect(provider.capabilities.extensions.skills == .native)
    #expect(provider.capabilities.extensions.pluginAgents == .native)
    #expect(provider.capabilities.extensions.pluginCommands == .unsupported)
    #expect(provider.capabilities.extensions.pluginMcpServers == .fallback)
    #expect(provider.capabilities.extensions.plugins == .unrecognized("from_the_future"))
    #expect(provider.capabilities.overridesAccountMcpServers && provider.capabilities.connectorCwd)
    #expect(provider.marketplaceFormat)
    #expect(snapshot.settings.autoApproveExtensionChanges)

    let server = try JSONDecoder().decode(
      ControlOutput.LocalMcpServer.self,
      from: Data(
        """
        {"name": "docs", "origin": null, "plugin": null, "sign_in": "not_needed", "runtime": "running",
         "runtime_message": null, "tool_count": 3, "oauth_sign_in": false, "copyable": true}
        """.utf8))
    #expect(server.copyable)
  }

  @Test func aSessionRequestOfAnExtensionActionCarriesWhatItAsksAndAFutureActionIsKept() throws {
    func request(_ action: String) throws -> ControlOutput.Event {
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          """
          {"type": "session_request", "request_id": "r", "session": "s1", "action": "\(action)", "kind": "hub",
           "workspace": "c1", "project": null, "agent": "claude", "target": null, "owner": null,
           "reopened_owners": [], "account": null, "conversation": null, "branches": [], "compatibility": {},
           "requested_at": 0, "extension": {"name": "tools", "kind": "plugin", "enabled": false, "server": "db"}}
          """.utf8))
    }
    guard case .sessionRequest(let known) = try request("set_extension_enabled") else {
      Issue.record("not a session_request")
      return
    }
    #expect(known.action == .setExtensionEnabled)
    #expect(known.extension?.name == "tools" && known.extension?.kind == .plugin)
    #expect(known.extension?.enabled == false && known.extension?.server == "db")
    guard case .sessionRequest(let future) = try request("an_action_from_a_newer_daemon") else {
      Issue.record("not a session_request")
      return
    }
    #expect(future.action == .unrecognized("an_action_from_a_newer_daemon"))
  }

  @Test func anUnknownEnumValueIsKeptInsteadOfFailing() throws {
    guard
      case .sessionInterrupted(let event) = try decode(
        ControlOutput.Event.self, "control-output/session-interrupted-unknown-status")
    else {
      Issue.record("not a session_interrupted")
      return
    }
    #expect(event.status == .unrecognized("hibernating"))
    #expect(event.status.rawValue == "hibernating")
    #expect(event.id == nil)
  }

  @Test func anUnknownEventIsDecodedAsUnrecognized() throws {
    let event = try decode(ControlOutput.Event.self, "control-output/unknown-event")
    #expect(event == .unrecognized("session_teleported"))
    #expect(event.tag == "session_teleported")
  }

  @Test func anErrorReplyCarriesItsCodeAndParameters() throws {
    guard case .error(let error) = try decode(ControlOutput.Event.self, "control-output/error") else {
      Issue.record("not an error")
      return
    }
    #expect(error.id == "r-12")
    #expect(error.code == "session_not_found")
    #expect(error.params == ["session": "s-9"])
  }

  @Test func aRecordEncodesBackToWhatWasDecoded() throws {
    let event = try decode(ControlOutput.Event.self, "control-output/session-upserted")
    let again = try JSONDecoder().decode(ControlOutput.Event.self, from: JSONEncoder().encode(event))
    #expect(again == event)
  }
}

@Suite struct ControlInputTests {
  @Test func anUpdateTellsAbsentNullAndAValueApart() throws {
    let request = try decode(ControlInput.Request.self, "control-input/update-workspace")
    #expect(request.id == "r-13")
    guard case .updateWorkspace(let update) = request.body else {
      Issue.record("not an update_workspace")
      return
    }
    #expect(update.projectSessionAgent == .null)
    #expect(update.icon == .value("🐙"))
    #expect(update.hubSessionPrompt == .absent)
    // In a map, `null` clears that key.
    let accounts: [String: String?] = ["claude": "a-1", "codex": nil]
    #expect(update.accounts == accounts)
  }

  @Test func anUpdateWritesNullForNullAndLeavesAnAbsentFieldOut() throws {
    let request = ControlInput.Request(
      body: .updateWorkspace(.init(workspace: "c-1", projectSessionAgent: .null, icon: .value("🐙"))), id: "r-14")
    let object = try encodedObject(request)
    #expect(object["type"] as? String == "update_workspace")
    #expect(object["id"] as? String == "r-14")
    #expect(object["workspace"] as? String == "c-1")
    #expect(object["project_session_agent"] is NSNull)
    #expect(object["icon"] as? String == "🐙")
    #expect(object.keys.contains("hub_session_prompt") == false)
    #expect(object.keys.contains("name") == false)
  }

  @Test func aRequestRoundTrips() throws {
    let request = try decode(ControlInput.Request.self, "control-input/update-workspace")
    #expect(try JSONDecoder().decode(ControlInput.Request.self, from: JSONEncoder().encode(request)) == request)
  }
}

@Suite struct ComposerQueueWireTests {
  @Test func aSessionsWholeQueueDecodesWithItsFailure() throws {
    guard
      case .sessionMessageQueue(let queue) = try decode(
        ControlOutput.Event.self, "control-output/session-message-queue")
    else {
      Issue.record("not a session_message_queue")
      return
    }
    #expect(queue.session == "s-7f3a")
    #expect(queue.messages.map(\.id) == ["q-1", "q-2"])
    let first = queue.messages[0]
    #expect(
      first.segments == [
        .image(.init(path: "/home/dev/.octoboard/composer/s-7f3a/p.png")), .text(.init(text: "Run the tests ")),
        .mention(.init(mention: .file, label: "main.rs", content: "src/main.rs")),
      ])
    #expect(first.mode == .whenIdle)
    #expect(first.state == .waiting)
    #expect(first.failure == nil)
    let second = queue.messages[1]
    #expect(second.command)
    #expect(second.segments == [.text(.init(text: "/compact"))])
    #expect(second.mode == .manual)
    #expect(second.state == .sending)
    #expect(second.failure?.kind == .notDelivered)
    #expect(second.failure?.code == "message_not_sent")
    #expect(second.failure?.params == ["agent": "Claude Code"])
    #expect(second.createdAt == 1_763_596_900_000)
  }

  @Test func aModeASegmentAMentionAndAFieldFromANewerDaemonAreKeptInsteadOfFailing() throws {
    guard
      case .sessionMessageQueue(let queue) = try decode(
        ControlOutput.Event.self, "control-output/session-message-queue-unknown-mode")
    else {
      Issue.record("not a session_message_queue")
      return
    }
    #expect(queue.messages.map(\.mode) == [.unrecognized("a_mode_from_a_newer_daemon")])
    #expect(
      queue.messages[0].segments == [
        .text(.init(text: "/compact")), .unrecognized("a_kind_from_a_newer_daemon"),
        .mention(.init(mention: .unrecognized("a_mention_from_a_newer_daemon"), label: "l", content: "c")),
      ])
  }

  @Test func theReplyToCreatingAMessageNamesTheNewMessage() throws {
    guard
      case .queuedMessageCreated(let created) = try decode(
        ControlOutput.Event.self, "control-output/queued-message-created")
    else {
      Issue.record("not a queued_message_created")
      return
    }
    #expect(created.id == "r-21")
    #expect(created.message == "q-9")
  }

  @Test func aCreateRequestWritesOnlyTheFieldsGivenAndTheModeAsTheDaemonReadsIt() throws {
    let bare = try encodedObject(
      ControlInput.Request(
        body: .createQueuedMessage(.init(session: "s-1", segments: [.text(.init(text: "hi"))])), id: "r-1"))
    #expect(
      bare as NSDictionary == [
        "type": "create_queued_message", "id": "r-1", "session": "s-1",
        "segments": [["kind": "text", "text": "hi"]],
      ] as NSDictionary)

    let full = try encodedObject(
      ControlInput.Request(
        body: .createQueuedMessage(
          .init(
            session: "s-1",
            segments: [
              .image(.init(path: "/c/p.png")), .mention(.init(mention: .session, label: "Review", content: "s-9")),
              .file(.init(path: "/c/n.txt")),
            ], command: true, mode: .whenIdle)
        ),
        id: "r-2"))
    #expect(full["mode"] as? String == "when_idle")
    #expect(full["command"] as? Bool == true)
    #expect(
      full["segments"] as? NSArray == [
        ["kind": "image", "path": "/c/p.png"],
        ["kind": "mention", "mention": "session", "label": "Review", "content": "s-9"],
        ["kind": "file", "path": "/c/n.txt"],
      ] as NSArray)
  }

  @Test func aSendMessageCarriesItsSegmentsAndAnUpdateOnlyTheSegmentsGiven() throws {
    let send = try encodedObject(
      ControlInput.Request(
        body: .sendMessage(.init(session: "s", segments: [.text(.init(text: "a"))])), id: "r"))
    #expect(send["segments"] as? NSArray == [["kind": "text", "text": "a"]] as NSArray)
    #expect(send["text"] == nil && send["images"] == nil)
    let bare = try encodedObject(
      ControlInput.Request(body: .updateQueuedMessage(.init(session: "s", message: "q", command: false)), id: "r"))
    #expect(bare["segments"] == nil)
  }

  @Test func theQueueManagementRequestsWriteTheFieldsOfTheirProtocolEntry() throws {
    func object(_ body: ControlInput.RequestBody) throws -> NSDictionary {
      var fields = try encodedObject(ControlInput.Request(body: body, id: "r"))
      fields["id"] = nil
      return fields as NSDictionary
    }
    #expect(
      try object(.setQueuedMessageMode(.init(session: "s", message: "q", mode: .manual)))
        == ["type": "set_queued_message_mode", "session": "s", "message": "q", "mode": "manual"])
    #expect(
      try object(.moveQueuedMessage(.init(session: "s", message: "q", position: 3)))
        == ["type": "move_queued_message", "session": "s", "message": "q", "position": 3])
    #expect(
      try object(.sendQueuedMessage(.init(session: "s", message: "q")))
        == ["type": "send_queued_message", "session": "s", "message": "q"])
    #expect(
      try object(.sendWaitingMessage(.init(session: "s", message: "m")))
        == ["type": "send_waiting_message", "session": "s", "message": "m"])
    #expect(
      try object(.withdrawQueuedMessage(.init(session: "s", message: "q")))
        == ["type": "withdraw_queued_message", "session": "s", "message": "q"])
    #expect(
      try object(.setSessionSendMode(.init(session: "s", mode: .now)))
        == ["type": "set_session_send_mode", "session": "s", "mode": "now"])
    #expect(
      try object(
        .updateQueuedMessage(
          .init(session: "s", message: "q", segments: [.file(.init(path: "/c/n.txt"))], command: false)))
        == [
          "type": "update_queued_message", "session": "s", "message": "q",
          "segments": [["kind": "file", "path": "/c/n.txt"]], "command": false,
        ])
  }
}

@Suite struct TerminalTests {
  @Test func aReplayEventDecodes() throws {
    guard case .replay(let replay) = try decode(TerminalOutput.TermEvent.self, "terminal-output/replay") else {
      Issue.record("not a replay")
      return
    }
    #expect(replay.length == 4096)
    #expect(replay.offset == 1_048_576)
    #expect(replay.answered == 12)
  }

  @Test func aResizeEncodesAsTheDaemonReadsIt() throws {
    let resize = try decode(TerminalInput.TermControl.self, "terminal-input/resize")
    #expect(resize == .resize(.init(cols: 120, rows: 40)))
    let object = try encodedObject(resize)
    #expect(object as NSDictionary == ["type": "resize", "cols": 120, "rows": 40] as NSDictionary)
  }
}

@Suite struct SupportTests {
  @Test func aWirePathIsShownDecodedAndKeptAsReceived() {
    #expect(WirePath.displayed("src/caf%C3%A9.txt") == "src/café.txt")
    #expect(WirePath.displayed("plain/path") == "plain/path")
    #expect(WirePath.displayed("bad%FFbyte") == "bad\u{FFFD}byte")
    #expect(WirePath.displayed("100%") == "100%")
  }

  @Test func anInstantIsMillisecondsSinceTheEpoch() {
    #expect(Date(epochMilliseconds: 1_500).timeIntervalSince1970 == 1.5)
  }
}
