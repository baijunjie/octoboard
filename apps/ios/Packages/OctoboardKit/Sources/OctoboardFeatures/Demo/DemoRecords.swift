#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo laptop's consoles, projects, sessions and settings as its daemon keeps them: creating, editing,
  /// renaming, archiving and deleting a record, or changing a setting, is answered as the daemon answers it (an ack, or
  /// the session opened) and broadcast as the record's upsert or deletion, or the settings updated, so the forms and
  /// switches that change them can be seen taking effect. Each connection starts again from its snapshot's records
  /// (`reset`).
  enum DemoRecords {
    private typealias F = ProtocolFixtures
    typealias Fields = ProtocolFixtures.Fields

    private struct Records {
      var consoles: [String: Fields] = [:]
      var projects: [String: Fields] = [:]
      var sessions: [String: Fields] = [:]
      var settings = "{}"
      var created = 0
    }

    private static let records = Mutex(Records())

    static func reset(consoles: [Fields], projects: [Fields], sessions: [Fields], settings: Fields) {
      func keyed(_ list: [Fields]) -> [String: Fields] {
        Dictionary(list.compactMap { record in (record["id"] as? String).map { ($0, record) } }) { first, _ in first }
      }
      records.withLock {
        $0 = Records(
          consoles: keyed(consoles), projects: keyed(projects), sessions: keyed(sessions),
          settings: F.frame(settings))
      }
    }

    /// Answers a request that changes a console, a project or a session; false for any other request.
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      let id = request.id
      var frames: [String] = []
      switch request.body {
      case .createConsole(let create):
        // `-demoRefuse <code>` refuses a new console with that code, for a dialog's failure alert and its remedy.
        if let code = UserDefaults.standard.string(forKey: "demoRefuse") {
          connection.deliver(F.error(id: id, code: code, message: "Refused.", params: ["account": "Work"]))
          return true
        }
        let console = records.withLock { records in
          records.created += 1
          let console = F.console(
            id: "c-new-\(records.created)", name: create.name, createdAt: nowMilliseconds(),
            ["default_agent": create.defaultAgent])
          records.consoles[console["id"] as! String] = console
          return console
        }
        frames = [F.consoleUpserted(console)]
      case .updateConsole(let update):
        guard
          let console = change(\.consoles, update.console, ["name": update.name.map { $0 as any Sendable }])
        else { return refuse(id, on: connection) }
        frames = [F.consoleUpserted(console)]
      case .deleteConsole(let delete):
        _ = records.withLock { $0.consoles.removeValue(forKey: delete.console) }
        frames = [F.consoleDeleted(delete.console)]
      case .addProject(let add):
        let project = records.withLock { records in
          records.created += 1
          let name = add.name ?? add.path.map { URL(fileURLWithPath: $0).lastPathComponent } ?? "project"
          let project = F.project(
            id: "p-new-\(records.created)", console: add.consoleId, name: name,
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
            ["name": update.name.map { $0 as any Sendable }, "pinned": update.pinned.map { $0 as any Sendable }])
        else { return refuse(id, on: connection) }
        frames = [F.projectUpserted(project)]
      case .deleteProject(let delete):
        _ = records.withLock { $0.projects.removeValue(forKey: delete.project) }
        frames = [F.projectDeleted(delete.project)]
      case .openSession(let open):
        let session = records.withLock { records in
          records.created += 1
          let session = F.session(
            id: "s-new-\(records.created)", console: open.consoleId, project: open.projectId,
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
      case .archiveSession(let archive):
        guard let session = change(\.sessions, archive.session, ["status": "archived", "ended_at": nowMilliseconds()])
        else { return refuse(id, on: connection) }
        frames = [F.sessionUpserted(session)]
      case .deleteSession(let delete):
        _ = records.withLock { $0.sessions.removeValue(forKey: delete.session) }
        frames = [F.sessionDeleted(delete.session)]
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
        connection.deliver(F.error(id: id, code: code, message: "Refused.", params: ["account": "Work"]))
        return true
      default:
        return false
      }
      for frame in frames { connection.deliver(frame) }
      connection.deliver(F.ack(id: id))
      return true
    }

    /// Sets a session's status, as the daemon does when its turn ends; the upsert to broadcast, nil for no such
    /// session.
    static func setStatus(_ status: String, of session: String) -> String? {
      change(\.sessions, session, ["status": status]).map(F.sessionUpserted)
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

    /// Withdraws the session's pending interaction and puts it back to working, as the daemon does once the prompt is
    /// seen gone.
    static func withdrawInteraction(of session: String) -> String? {
      change(\.sessions, session, ["status": "working", "interaction": NSNull()]).map(F.sessionUpserted)
    }

    /// Sets the fields given (a nil value leaves its field alone) on the record `id` of `kind`, counting a version for
    /// each field changed, as the daemon does; nil when there is no such record.
    private static func change(
      _ kind: WritableKeyPath<Records, [String: Fields]>, _ id: String, _ fields: [String: (any Sendable)?]
    ) -> Fields? {
      records.withLock { records in
        guard var record = records[keyPath: kind][id] else { return nil }
        var versions = record["versions"] as? Fields ?? [:]
        for case (let key, let value?) in fields {
          record[key] = value
          versions[key] = ((versions[key] as? Int) ?? 0) + 1
        }
        if record["versions"] != nil { record["versions"] = versions }
        records[keyPath: kind][id] = record
        return record
      }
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
