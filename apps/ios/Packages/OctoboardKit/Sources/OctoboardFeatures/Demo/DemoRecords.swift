#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo laptop's workspaces, projects, sessions and settings as its daemon keeps them: creating, editing,
  /// renaming, archiving and deleting a record, or changing a setting, is answered as the daemon answers it (an ack, or
  /// the session opened) and broadcast as the record's upsert or deletion, or the settings updated, so the forms and
  /// switches that change them can be seen taking effect. Each connection starts again from its snapshot's records
  /// (`reset`).
  enum DemoRecords {
    private typealias F = ProtocolFixtures
    typealias Fields = ProtocolFixtures.Fields

    private struct Records {
      var workspaces: [String: Fields] = [:]
      var projects: [String: Fields] = [:]
      var sessions: [String: Fields] = [:]
      var settings = "{}"
      var created = 0
    }

    private static let records = Mutex(Records())

    static func reset(workspaces: [Fields], projects: [Fields], sessions: [Fields], settings: Fields) {
      func keyed(_ list: [Fields]) -> [String: Fields] {
        Dictionary(list.compactMap { record in (record["id"] as? String).map { ($0, record) } }) { first, _ in first }
      }
      records.withLock {
        $0 = Records(
          workspaces: keyed(workspaces), projects: keyed(projects), sessions: keyed(sessions),
          settings: F.frame(settings))
      }
    }

    static func projectPath(_ id: String) -> String? {
      records.withLock { $0.projects[id]?["path"] as? String }
    }

    /// Answers a request that changes a workspace, a project or a session; false for any other request.
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      let id = request.id
      var frames: [String] = []
      switch request.body {
      case .createWorkspace(let create):
        // `-demoRefuse <code>` refuses a new workspace with that code, for a dialog's failure alert and its remedy.
        if let code = UserDefaults.standard.string(forKey: "demoRefuse") {
          connection.deliver(F.error(id: id, code: code, message: "Refused.", params: ["account": "Work"]))
          return true
        }
        let workspace = records.withLock { records in
          records.created += 1
          let workspace = F.workspace(
            id: "c-new-\(records.created)", name: create.name, createdAt: nowMilliseconds(),
            [
              "default_agent": create.defaultAgent,
              "launch": mergeLaunch(creationChanges(create.launch), into: [:]),
              "project_session_launch": mergeLaunch(creationChanges(create.projectSessionLaunch), into: [:]),
            ])
          records.workspaces[workspace["id"] as! String] = workspace
          return workspace
        }
        frames = [F.workspaceUpserted(workspace)]
      case .updateWorkspace(let update):
        let workspace = change(
          \.workspaces, update.workspace,
          ["name": update.name.map { $0 as any Sendable }, "default_agent": update.defaultAgent]
        ) { record in
          if let launch = update.launch {
            record["launch"] = mergeLaunch(launch, into: record["launch"] as? Fields ?? [:])
          }
          if let launch = update.projectSessionLaunch {
            record["project_session_launch"] = mergeLaunch(
              launch, into: record["project_session_launch"] as? Fields ?? [:])
          }
        }
        guard let workspace else { return refuse(id, on: connection) }
        frames = [F.workspaceUpserted(workspace)]
      case .listAgentModels(let list):
        let models: [Fields] = ["Standard", "Extended"].map { name in
          [
            "id": "\(list.agent)-\(name.lowercased())", "name": name,
            "efforts": ["low", "high"], "available": true,
          ]
        }
        connection.deliver(F.frame(["type": "agent_models", "id": id ?? "", "agent": list.agent, "models": models]))
        return true
      case .deleteWorkspace(let delete):
        _ = records.withLock { $0.workspaces.removeValue(forKey: delete.workspace) }
        frames = [F.workspaceDeleted(delete.workspace)]
      case .addProject(let add):
        let project = records.withLock { records in
          records.created += 1
          let name = add.name ?? add.path.map { URL(fileURLWithPath: $0).lastPathComponent } ?? "project"
          let project = F.project(
            id: "p-new-\(records.created)", workspace: add.workspaceId, name: name,
            [
              "path": add.path ?? "/home/dev/\(name)",
              "description": add.description.map { $0 as any Sendable } ?? NSNull(),
            ])
          records.projects[project["id"] as! String] = project
          return project
        }
        frames = [F.projectUpserted(project)]
      case .updateProject(let update):
        guard
          let project = change(
            \.projects, update.project,
            [
              "name": update.name.map { $0 as any Sendable },
              "description": update.description.isAbsent
                ? nil : (update.description.value.map { $0 as any Sendable } ?? NSNull()),
              "pinned": update.pinned.map { $0 as any Sendable },
            ])
        else { return refuse(id, on: connection) }
        frames = [F.projectUpserted(project)]
      case .deleteProject(let delete):
        _ = records.withLock { $0.projects.removeValue(forKey: delete.project) }
        frames = [F.projectDeleted(delete.project)]
      case .openSession(let open):
        let session = records.withLock { records in
          records.created += 1
          let session = F.session(
            id: "s-new-\(records.created)", workspace: open.workspaceId, project: open.projectId,
            title: open.title ?? "New session", status: "idle", startedAt: nowMilliseconds(),
            ["agent": open.agent ?? "claude"])
          records.sessions[session["id"] as! String] = session
          return session
        }
        connection.deliver(F.sessionUpserted(session))
        connection.deliver(F.frame(["type": "session_opened", "id": id ?? "", "session": session]))
        return true
      case .renameSession(let rename):
        guard let session = change(\.sessions, rename.session, ["title": rename.title])
        else { return refuse(id, on: connection) }
        frames = [F.sessionUpserted(session)]
      case .setSessionColour(let choice):
        if let code = UserDefaults.standard.string(forKey: "demoRefuse") {
          connection.deliver(F.error(id: id, code: code, message: "Refused."))
          return true
        }
        guard let session = change(\.sessions, choice.session, ["colour": choice.colour.rawValue])
        else { return refuse(id, on: connection) }
        frames = [F.sessionUpserted(session)]
      case .setSessionPinned(let mark):
        guard let session = change(\.sessions, mark.session, ["pinned": mark.pinned])
        else { return refuse(id, on: connection) }
        frames = [F.sessionUpserted(session)]
      case .setSessionLocked(let mark):
        guard let session = change(\.sessions, mark.session, ["locked": mark.locked])
        else { return refuse(id, on: connection) }
        frames = [F.sessionUpserted(session)]
      case .inspectSessionBranches:
        connection.deliver(
          F.frame(["type": "session_branches_inspected", "id": id ?? "", "items": [Fields](), "processes": [Fields]()]))
        return true
      case .archiveSession(let archive):
        guard let session = change(\.sessions, archive.session, ["status": "archived", "ended_at": nowMilliseconds()])
        else { return refuse(id, on: connection) }
        frames = [F.sessionUpserted(session)]
      case .resumeSession(let resume):
        guard let upsert = setStatus("working", of: resume.session)
        else { return refuse(id, on: connection) }
        frames = [upsert]
      case .readSessionHistory(let read):
        let messages: [Fields] = [
          ["speaker": "user", "text": "Summarize the investigation.", "turn": 1],
          ["speaker": "agent", "text": "The investigation is complete.", "turn": 1],
        ]
        connection.deliver(
          F.frame(["type": "session_history", "id": id ?? "", "session": read.session, "messages": messages]))
        return true
      case .deleteSession(let delete):
        frames = [Self.delete(session: delete.session)]
      case .detectDirectoryAgent, .probeGitRemote:
        // What the project form asks about its location: nothing found there, and no directory yet.
        connection.deliver(
          F.frame(["type": "agent_detected", "id": id ?? "", "agent": NSNull(), "directory_exists": false]))
        return true
      case .updateSettings(let update):
        frames = [changeSettings(update)]
      case .switchSessionAccount:
        // `-demoRefuse <code>` refuses an account switch with that code, for the batch's failure alert and its remedy;
        // otherwise the demo's own scripted handling answers it.
        guard let code = UserDefaults.standard.string(forKey: "demoRefuse") else { return false }
        connection.deliver(F.error(id: id, code: code, message: "Refused.", params: DemoAcceptance.refusalParams(code)))
        return true
      default:
        return false
      }
      for frame in frames { connection.deliver(frame) }
      connection.deliver(F.ack(id: id))
      return true
    }

    static func clearQuestions(_ session: String) -> String? {
      change(\.sessions, session, ["status": "idle"]) { record in
        record["pending_question_set"] = nil
      }.map(F.sessionUpserted)
    }

    /// Sets a session's status, as the daemon does when its turn ends; the upsert to broadcast, nil for no such
    /// session.
    static func setStatus(_ status: String, of session: String) -> String? {
      change(\.sessions, session, ["status": status]).map(F.sessionUpserted)
    }

    /// Sets a session's context size, keeping the window; the upsert to broadcast, nil for no such session.
    static func setContext(tokens: Int, percent: Int, of session: String) -> String? {
      change(\.sessions, session, [:]) { record in
        var context = record["context"] as? Fields ?? [:]
        context["tokens"] = tokens
        context["used_percent"] = percent
        record["context"] = context
      }.map(F.sessionUpserted)
    }

    /// Makes a session's context size unknown; the upsert to broadcast, nil for no such session.
    static func clearContext(of session: String) -> String? {
      change(\.sessions, session, [:]) { $0["context"] = nil }.map(F.sessionUpserted)
    }

    /// Deletes a session; the deletion to broadcast.
    static func delete(session: String) -> String {
      _ = records.withLock { $0.sessions.removeValue(forKey: session) }
      return F.sessionDeleted(session)
    }

    /// Sets a session's default send mode, as `set_session_send_mode` does; the upsert to broadcast, nil for no such
    /// session.
    static func setSendMode(_ mode: String, of session: String) -> String? {
      change(\.sessions, session, ["send_mode": mode]).map(F.sessionUpserted)
    }

    /// A session's default send mode as held; nil for no such session.
    static func sendMode(of session: String) -> String? {
      records.withLock { $0.sessions[session]?["send_mode"] as? String }
    }

    /// Sets the fields given (a nil value leaves its field alone) on the record `id` of `kind`, counting a version for
    /// each field changed, as the daemon does; nil when there is no such record.
    private static func change(
      _ kind: WritableKeyPath<Records, [String: Fields]>, _ id: String, _ fields: [String: (any Sendable)?],
      transform: (inout Fields) -> Void = { _ in }
    ) -> Fields? {
      records.withLock { records in
        guard var record = records[keyPath: kind][id] else { return nil }
        var versions = record["versions"] as? Fields ?? [:]
        for case (let key, let value?) in fields {
          record[key] = value
          versions[key] = ((versions[key] as? Int) ?? 0) + 1
        }
        if record["versions"] != nil { record["versions"] = versions }
        transform(&record)
        records[keyPath: kind][id] = record
        return record
      }
    }

    private static func creationChanges(_ launch: [String: ControlInput.Launch]?) -> [String: ControlInput.LaunchChange]
    {
      (launch ?? [:]).mapValues {
        .init(model: $0.model, effort: $0.effort, compatibility: $0.compatibility?.mapValues(Optional.some))
      }
    }

    private static func mergeLaunch(_ changes: [String: ControlInput.LaunchChange], into held: Fields) -> Fields {
      var result = held
      for (agent, patch) in changes {
        var launch = result[agent] as? Fields ?? [:]
        if !patch.model.isAbsent { launch["model"] = patch.model.value }
        if !patch.effort.isAbsent { launch["effort"] = patch.effort.value }
        var compatibility = launch["compatibility"] as? [String: Bool] ?? [:]
        for (key, value) in patch.compatibility ?? [:] { compatibility[key] = value }
        launch["compatibility"] = compatibility
        result[agent] = launch
      }
      return result
    }

    /// Sets each setting `update` names over the settings held, counting a version for each, as the daemon does, and
    /// returns the `settings_updated` frame. The settings are held as their JSON text, since a setting can be any JSON
    /// value.
    private static func changeSettings(_ update: ControlInput.RequestBody.UpdateSettings) -> String {
      func object(_ data: Data?) -> [String: Any] {
        data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:]
      }
      let changes = object(try? JSONEncoder().encode(update))
        .filter { $0.key != "base_versions" && !($0.value is NSNull) }
      let text = records.withLock { records in
        var settings = object(Data(records.settings.utf8))
        var versions = settings["versions"] as? [String: Any] ?? [:]
        for (key, value) in changes {
          settings[key] = value
          versions[key] = ((versions[key] as? Int) ?? 0) + 1
        }
        settings["versions"] = versions
        let data = (try? JSONSerialization.data(withJSONObject: settings, options: [.sortedKeys])) ?? Data("{}".utf8)
        records.settings = String(decoding: data, as: UTF8.self)
        return records.settings
      }
      return #"{"settings":\#(text),"type":"settings_updated"}"#
    }

    private static func refuse(_ id: String?, on connection: ScriptedConnection) -> Bool {
      connection.deliver(F.error(id: id, code: "not_found", message: "The demo daemon holds no such record."))
      return true
    }
  }
#endif
