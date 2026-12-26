import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures
private typealias C = ConfigurationFixtures

@Suite struct ConfigurationFileTests {
  @Test func aDocumentIsTheJSONOfAFileOfUTF8Text() throws {
    let document = try ConfigurationFile.document(Data(#"{"format":"octoboard-configuration","version":4}"#.utf8))
    #expect(document.member("version") == .number(4))
  }

  @Test func aFileThatIsNotTextOrNotJSONOrTooLargeIsRefusedBeforeTheDaemonIsAsked() {
    #expect(throws: ConfigurationFileFailure.notText) { try ConfigurationFile.document(Data([0xFF, 0xFE, 0x00])) }
    #expect(throws: ConfigurationFileFailure.notJSON) { try ConfigurationFile.document(Data("octoboard".utf8)) }
    #expect(throws: ConfigurationFileFailure.notJSON) { try ConfigurationFile.document(Data()) }
    #expect(throws: ConfigurationFileFailure.tooLarge) {
      try ConfigurationFile.document(Data(count: ConfigurationFile.sizeLimit + 1))
    }
  }
}

@Suite struct ImportProgressTests {
  private func event(_ item: ProtocolFixtures.Fields, _ state: String, extra: ProtocolFixtures.Fields = [:])
    throws -> ControlOutput.Event.ConfigurationImportProgress
  {
    try decoded(F.merged(["import_id": "tok", "item": item, "state": state], extra))
  }

  @Test func eachItemKeepsTheLastStateReportedForIt() throws {
    var progress = ImportProgress()
    progress.apply(try event(["kind": "workspace", "workspace": 0], "waiting"))
    progress.apply(try event(["kind": "project", "workspace": 0, "project": 1], "waiting"))
    progress.apply(try event(["kind": "workspace", "workspace": 0], "creating"))
    #expect(progress.states[.workspace(0)] == .creating)
    #expect(progress.count == (0, 2))
    progress.apply(try event(["kind": "workspace", "workspace": 0], "done"))
    progress.apply(try event(["kind": "project", "workspace": 0, "project": 1], "cloning"))
    #expect(progress.states[.project(workspace: 0, project: 1)] == .cloning)
    #expect(progress.count == (1, 2))
  }

  @Test func aFailureAndANotAttemptedItemAreSettled() throws {
    var progress = ImportProgress()
    let failure: F.Fields = ["error": ["code": "path_not_found", "params": F.Fields(), "message": "gone"] as F.Fields]
    progress.apply(try event(["kind": "account", "agent": "claude", "account": 0], "failed", extra: failure))
    progress.apply(try event(["kind": "project", "workspace": 1, "project": 0], "not_attempted"))
    progress.apply(try event(["kind": "clone_dir"], "waiting"))
    progress.apply(try event(["kind": "agent_settings"], "done"))
    progress.apply(try event(["kind": "settings"], "creating"))
    #expect(progress.count == (3, 5))
    guard case .failed(let error)? = progress.states[.account(agent: "claude", account: 0)] else {
      Issue.record("not failed")
      return
    }
    #expect(error.code == "path_not_found")
  }

  @Test func anItemOrAStateThisBuildDoesNotKnowIsNotListed() throws {
    var progress = ImportProgress()
    progress.apply(try event(["kind": "bookmark"], "done"))
    progress.apply(try event(["kind": "workspace", "workspace": 0], "frozen"))
    #expect(progress.states.isEmpty)
  }
}

/// The daemon's answer to inspecting a document with one workspace of one project and general and appearance sections.
private func inspected(id: String) -> String {
  F.frame([
    "type": "configuration_inspected", "id": id, "settings_sections": ["general", "appearance"],
    "settings_versions": ["resume_sessions_on_start": 3] as F.Fields, "settings": C.settings(),
    "workspaces": [
      C.workspace("W", projects: [C.project("p", offers: C.offers(exported: "/p"), default: "exported_path")])
    ],
  ])
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ConfigurationImportFlowTests {
  private let document: JSONValue = .object(["format": .string("octoboard-configuration"), "version": .number(4)])

  private func connect(answer: @escaping @Sendable (ControlInput.Request, ScriptedConnection) -> Void) async
    -> (DeviceClient, ScriptedLink)
  {
    let link = ScriptedLink(deviceID: "d") { connection in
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

  @Test func theInspectionOpensTheReviewOfWhatTheDaemonFound() async throws {
    let (client, link) = await connect { request, connection in
      if case .inspectConfiguration = request.body, let id = request.id { connection.deliver(inspected(id: id)) }
    }
    let flow = try await ConfigurationImportFlow.inspect(client: client, fileName: "a.json", document: document)
    #expect(flow.fileName == "a.json")
    #expect(flow.review.projects[0][0].placement == .exportedPath)
    #expect(link.current?.sent.contains { $0.body == .inspectConfiguration(.init(document: document)) } == true)
    client.stop()
  }

  @Test func aRefusedFileIsTheDaemonsRefusal() async throws {
    let (client, _) = await connect { request, connection in
      if let id = request.id {
        connection.deliver(F.error(id: id, code: "configuration_not_recognised", message: "no"))
      }
    }
    await #expect(throws: RequestError.daemon(DaemonError(code: "configuration_not_recognised", message: "no"))) {
      try await ConfigurationImportFlow.inspect(client: client, fileName: "a.json", document: document)
    }
    client.stop()
  }

  @Test func theImportFollowsItsProgressAndAppliesTheSettingsTheDaemonSaysItAppliedToThisAppAlone() async throws {
    let (client, link) = await connect { request, connection in
      guard let id = request.id else { return }
      switch request.body {
      case .inspectConfiguration:
        connection.deliver(inspected(id: id))
      case .importConfiguration(let apply):
        let token = apply.importId.value ?? ""
        connection.deliver(
          F.frame([
            "type": "configuration_import_progress", "import_id": "someone else",
            "item": ["kind": "settings"] as F.Fields, "state": "done",
          ]))
        connection.deliver(
          F.frame([
            "type": "configuration_import_progress", "import_id": token,
            "item": ["kind": "workspace", "workspace": 0] as F.Fields, "state": "creating",
          ]))
        connection.deliver(
          F.frame([
            "type": "configuration_imported", "id": id,
            "settings_applied": [
              "appearance": "dark", "terminal_font_size": 20, "session_order": ["sessions": "started"],
            ] as F.Fields,
            "workspaces": [
              [
                "workspace": "c9", "name": "W", "status": "created", "account_fallbacks": [F.Fields](),
                "projects": [F.Fields](),
              ] as F.Fields
            ],
          ]))
      default: break
      }
    }
    let store = ClientSettingsStore(storage: MemoryStorage())
    store.settings.markdownStyle = .latex
    store.settings.appLock = true
    let flow = try await ConfigurationImportFlow.inspect(client: client, fileName: "a.json", document: document)
    flow.review.checked[.settings] = true
    try await flow.apply(settings: store)
    #expect(store.settings.theme == .system)
    #expect(store.settings.terminalFontSize == 15)
    #expect(store.settings.markdownStyle == .latex)
    #expect(store.settings.appLock)
    #expect(flow.appliedHere.sessions == .started)
    #expect(store.settings.sessionOrder.sessions == .started)
    #expect(flow.progress.states == [.workspace(0): .creating])
    guard case .result(let result) = flow.stage else {
      Issue.record("no result")
      return
    }
    #expect(result.workspaces.first?.name == "W")
    let sent = link.current?.sent.compactMap { request -> ControlInput.RequestBody.ImportConfiguration? in
      if case .importConfiguration(let apply) = request.body { return apply }
      return nil
    }
    #expect(sent?.first?.applySettings == [.general])
    #expect(sent?.first?.document == document)
    client.stop()
  }

  @Test func nothingOfThisAppsSettingsIsAppliedWhenTheDaemonAppliedNone() async throws {
    let (client, _) = await connect { request, connection in
      guard let id = request.id else { return }
      if case .inspectConfiguration = request.body {
        connection.deliver(inspected(id: id))
      } else if case .importConfiguration = request.body {
        connection.deliver(
          F.frame(["type": "configuration_imported", "id": id, "workspaces": [F.Fields]()]))
      }
    }
    let store = ClientSettingsStore(storage: MemoryStorage())
    let flow = try await ConfigurationImportFlow.inspect(client: client, fileName: "a.json", document: document)
    try await flow.apply(settings: store)
    #expect(store.settings == ClientSettings())
    client.stop()
  }

  @Test func aRefusedImportIsBackAtTheReviewWithEveryChoiceAndAConflictSendsTheUserToTheFileAgain() async throws {
    let (client, _) = await connect { request, connection in
      guard let id = request.id else { return }
      if case .inspectConfiguration = request.body {
        connection.deliver(inspected(id: id))
      } else if case .importConfiguration = request.body {
        connection.deliver(
          F.error(id: id, code: "write_conflict", message: "changed", params: ["fields": "x", "versions": "{}"]))
      }
    }
    let flow = try await ConfigurationImportFlow.inspect(client: client, fileName: "a.json", document: document)
    flow.review.choose(.skip, workspace: 0, project: 0)
    do {
      try await flow.apply(settings: nil)
      Issue.record("not refused")
    } catch .conflict {
    } catch {
      Issue.record("not a conflict: \(error)")
    }
    guard case .review = flow.stage else {
      Issue.record("not back at the review")
      return
    }
    #expect(flow.review.projects[0][0].placement == .skip)
    client.stop()
  }

  @Test func anotherRefusalIsTheDaemonsAndNothingIsSentWhereNothingIsToImport() async throws {
    let (client, link) = await connect { request, connection in
      guard let id = request.id else { return }
      if case .inspectConfiguration = request.body {
        connection.deliver(inspected(id: id))
      } else if case .importConfiguration = request.body {
        connection.deliver(F.error(id: id, code: "import_resolution_invalid", message: "bad"))
      }
    }
    let flow = try await ConfigurationImportFlow.inspect(client: client, fileName: "a.json", document: document)
    do {
      try await flow.apply(settings: nil)
      Issue.record("not refused")
    } catch .failed(let error) {
      #expect(error == .daemon(DaemonError(code: "import_resolution_invalid", message: "bad")))
    } catch {
      Issue.record("not a refusal: \(error)")
    }
    let before = link.current?.sent.count ?? 0
    flow.review.checked[.workspaces] = false
    try await flow.apply(settings: nil)
    #expect(link.current?.sent.count == before)
    client.stop()
  }
}
