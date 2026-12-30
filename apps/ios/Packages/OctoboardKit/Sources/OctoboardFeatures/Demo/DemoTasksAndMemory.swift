#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo laptop's scheduled tasks and memory: listed, run, turned on and off, deleted and saved as the daemon
  /// answers and broadcasts them, so the Scheduled tasks page, the memory screens and the Memory section of Settings
  /// can be seen working.
  enum DemoTasksAndMemory {
    private typealias F = ProtocolFixtures
    typealias Fields = ProtocolFixtures.Fields

    private struct State {
      var tasks: [Fields] = DemoTasksAndMemory.startTasks
      var memory: [Fields] = DemoTasksAndMemory.startMemory
      var created = 0
    }

    private static let state = Mutex(State())

    private static let launch: Fields = ["compatibility": Fields()]

    private static var startTasks: [Fields] {
      let now = nowMilliseconds()
      let dependencySchedule: Fields =
        UserDefaults.standard.bool(forKey: "demoUnknownTaskSchedule")
        ? ["kind": "future_schedule"]
        : ["kind": "weekly", "time": ["hour": 9, "minute": 30], "days": ["monday", "thursday"]]
      // Every state of a row at once, with titles too long for it.
      let states = UserDefaults.standard.bool(forKey: "demoTaskStates")
      let longLaunch: Fields = [
        "title": "Quarterly dependency, licence and security audit for every service in the monorepo",
        "compatibility": Fields(),
      ]
      return [
        [
          "id": "t-deps", "workspace_id": "c-octo", "project_id": "p-octoboard",
          "launch": ["title": "Dependency updates", "agent": "claude", "compatibility": Fields()] as Fields,
          "prompt": "Check for dependency updates and open a pull request for the safe ones",
          "schedule": dependencySchedule,
          "enabled": true, "created_at": now - 86_400_000 * 9, "updated_at": now - 86_400_000 * 9,
          "next_run_at": now + 3_600_000 * 26, "last_run_at": now - 3_600_000 * 46, "run_sessions": [String](),
          "auto_archive": true, "catch_up_hours": 24, "script": NSNull(), "script_running": false,
        ],
        [
          "id": "t-ci", "workspace_id": "c-octo", "project_id": "p-octoboard",
          "launch": ["title": "Fix a failing main", "compatibility": Fields()] as Fields,
          "prompt": "The main branch's checks failed: find out why and fix it",
          "schedule": ["kind": "hourly", "minute": 15] as Fields,
          "enabled": true, "created_at": now - 86_400_000 * 2, "updated_at": now - 86_400_000 * 2,
          "next_run_at": now + 60_000 * 20, "last_run_at": now - 60_000 * 40, "run_sessions": [String](),
          "auto_archive": false, "catch_up_hours": 0, "script_running": states,
          "script": [
            "source": ["kind": "file", "path": "/home/dev/bin/main-failed", "args": ["--branch", "main"]] as Fields,
            "condition": "exit_code_nonzero", "timeout_seconds": 300,
          ] as Fields,
        ],
        [
          "id": "t-digest", "workspace_id": "c-octo", "project_id": NSNull(), "launch": states ? longLaunch : launch,
          "prompt": "Summarise yesterday's merged pull requests",
          "schedule": ["kind": "daily", "time": ["hour": 8, "minute": 0]] as Fields,
          "enabled": false, "created_at": now - 86_400_000 * 3, "updated_at": now - 86_400_000,
          "next_run_at": NSNull(), "last_run_at": now - 86_400_000 * 2, "run_sessions": [String](),
          "auto_archive": false, "catch_up_hours": 0, "script": NSNull(), "script_running": false,
        ],
      ]
    }

    /// The notification fixture uses a user-initiated run so both events arrive after the switch has been set.
    private static func deliverNotificationRun(task: String, on connection: ScriptedConnection) {
      if let waiting = DemoRecords.setStatus("waiting_user", of: "s-site") { connection.deliver(waiting) }
      connection.deliver(
        F.frame([
          "type": "scheduled_task_run_added",
          "run": [
            "id": UUID().uuidString, "task_id": task, "ran_at": nowMilliseconds(), "due_at": NSNull(),
            "trigger": "run_now",
            "outcome": [
              "kind": "failed", "code": "script_timed_out", "params": ["timeout_seconds": "60"],
              "message": "The script did not finish within 60 seconds.",
            ] as Fields,
          ] as Fields,
        ]))
    }

    /// What a run on the Automatic agent passed over, a cause of each kind that leaves an account or an agent out.
    private static let unusableAccounts = """
      [{"agent":"Claude Code","account":"Work","cause":"quota_exhausted"},\
      {"agent":"Claude Code","account":"Personal","cause":"not_signed_in"},\
      {"agent":"Codex","account":"Team","cause":"disabled"},\
      {"agent":"Grok Build","cause":"agent_not_installed"}]
      """

    /// What a run of the demo's script came to.
    private static func scriptOutcome(_ end: Fields, stdout: String, stderr: String = "", held: Bool) -> Fields {
      [
        "end": end, "stdout_tail": stdout, "stderr_tail": stderr, "stdout_cut": false, "stderr_cut": false,
        "condition_held": held,
      ]
    }

    private static var startMemory: [Fields] {
      if UserDefaults.standard.bool(forKey: "demoEmptyMemory") { return [] }
      let now = nowMilliseconds()
      return [
        [
          "id": "m-1", "summary": "How the user likes replies to be written", "content": "Short sentences.",
          "local": false, "created_at": now - 86_400_000 * 4, "updated_at": now - 3_600_000 * 5,
          "updated_by": ["kind": "agent", "agent": "claude"] as Fields, "version": 3,
        ],
        [
          "id": "m-2", "summary": "Where the scratch daemon keeps its HOME", "content": "/tmp/octo-home",
          "creator_session_id": "s-old",
          "local": true, "created_at": now - 86_400_000 * 2, "updated_at": now - 86_400_000 * 2,
          "updated_by": ["kind": "user"] as Fields, "version": 1,
        ],
      ]
    }

    static func reset() { state.withLock { $0 = State() } }

    private static func scope(_ workspace: String?, _ project: String?) -> Fields {
      if let workspace { return ["kind": "workspace", "workspace_id": workspace] }
      _ = project
      return ["kind": "place", "host_id": "local", "path": "/home/dev/octoboard"]
    }

    /// Answers a request about scheduled tasks or memory; false for any other request.
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      let id: any Sendable = request.id ?? NSNull()
      switch request.body {
      case .listScheduledTasks:
        let tasks = state.withLock { $0.tasks }
        connection.deliver(F.frame(["type": "scheduled_tasks_listed", "id": id, "tasks": tasks, "time_zone": "UTC"]))
      case .listScheduledTaskRuns(let list):
        let now = nowMilliseconds()
        let runs: [Fields] =
          list.task == "t-deps"
          ? [
            [
              "id": "r-2", "task_id": "t-deps", "ran_at": now - 3_600_000 * 46, "due_at": now - 3_600_000 * 46,
              "trigger": "scheduled",
              "outcome": ["kind": "started", "session": "s-sidebar", "started_independent": false] as Fields,
            ],
            [
              "id": "r-1", "task_id": "t-deps", "ran_at": now - 86_400_000 * 5, "due_at": NSNull(),
              "trigger": "run_now",
              "outcome": [
                "kind": "failed", "code": "account_quota_exhausted", "params": Fields(),
                "message": "The account's quota is used up.",
              ] as Fields,
            ],
          ]
          : list.task == "t-ci"
            ? [
              [
                "id": "r-ci-3", "task_id": "t-ci", "ran_at": now - 60_000 * 40, "due_at": now - 60_000 * 45,
                "trigger": "scheduled",
                "outcome": [
                  "kind": "condition_not_met",
                  "script": scriptOutcome(
                    ["kind": "exited", "code": 0], stdout: "main: all 14 checks passed\n", held: false),
                ] as Fields,
              ],
              [
                "id": "r-ci-2", "task_id": "t-ci", "ran_at": now - 60_000 * 100, "due_at": now - 60_000 * 105,
                "trigger": "scheduled",
                "outcome": [
                  "kind": "started", "session": "s-sidebar", "started_independent": false,
                  "script": scriptOutcome(
                    ["kind": "exited", "code": 1], stdout: "main: 1 of 14 checks failed\n  lint: unused import\n",
                    stderr: "warning: retrying the status request\n", held: true),
                ] as Fields,
              ],
              [
                "id": "r-ci-1", "task_id": "t-ci", "ran_at": now - 60_000 * 160, "due_at": NSNull(),
                "trigger": "run_now",
                "outcome": [
                  "kind": "failed", "code": "script_timed_out", "params": ["timeout_seconds": "300"] as Fields,
                  "message": "The script did not finish within 300 seconds.",
                  "script": scriptOutcome(["kind": "timed_out"], stdout: "waiting for the status API…\n", held: false),
                ] as Fields,
              ],
            ]
            : list.task == "t-digest"
              ? [
                [
                  "id": "r-digest-1", "task_id": "t-digest", "ran_at": now - 86_400_000 * 2, "due_at": NSNull(),
                  "trigger": "run_now",
                  "outcome": [
                    "kind": "failed", "code": "no_usable_account",
                    "params": ["accounts": unusableAccounts] as Fields,
                    "message": "No account can be used.",
                  ] as Fields,
                ]
              ] : []
        connection.deliver(F.frame(["type": "scheduled_task_runs_listed", "id": id, "task": list.task, "runs": runs]))
      case .setScheduledTaskEnabled(let set):
        guard let task = change(set.task, ["enabled": set.enabled]) else {
          return unknownTask(set.task, request, on: connection)
        }
        connection.deliver(F.frame(["type": "scheduled_task_upserted", "task": task]))
        connection.deliver(F.frame(["type": "scheduled_task_saved", "id": id, "task": task]))
      case .updateScheduledTask(let update):
        var fields: Fields = ["updated_at": nowMilliseconds()]
        if let prompt = update.prompt { fields["prompt"] = prompt }
        if let schedule = update.schedule { fields["schedule"] = json(schedule) }
        if let launch = update.launch { fields["launch"] = json(launch) }
        if let archive = update.autoArchive { fields["auto_archive"] = archive }
        if let catchUp = update.catchUpHours { fields["catch_up_hours"] = catchUp }
        switch update.script {
        case .absent: break
        case .null: fields["script"] = NSNull()
        case .value(let script): fields["script"] = json(script)
        }
        guard let task = change(update.task, fields) else {
          return unknownTask(update.task, request, on: connection)
        }
        connection.deliver(F.frame(["type": "scheduled_task_upserted", "task": task]))
        connection.deliver(F.frame(["type": "scheduled_task_saved", "id": id, "task": task]))
      case .createScheduledTask(let create):
        let now = nowMilliseconds()
        let task: Fields = state.withLock { held in
          held.created += 1
          let task: Fields = [
            "id": "t-new-\(held.created)", "workspace_id": create.workspaceId,
            "project_id": create.projectId.map { $0 as any Sendable } ?? NSNull(),
            "launch": create.launch.map { json($0) } ?? (launch as any Sendable),
            "prompt": create.prompt, "schedule": json(create.schedule), "enabled": create.enabled ?? true,
            "created_at": now, "updated_at": now, "next_run_at": now + 3_600_000, "last_run_at": NSNull(),
            "run_sessions": [String](), "auto_archive": create.autoArchive ?? false,
            "catch_up_hours": create.catchUpHours ?? 0,
            "script": create.script.map { json($0) } ?? NSNull(), "script_running": false,
          ]
          held.tasks.append(task)
          return task
        }
        connection.deliver(F.frame(["type": "scheduled_task_upserted", "task": task]))
        connection.deliver(F.frame(["type": "scheduled_task_saved", "id": id, "task": task]))
      case .deleteScheduledTask(let delete):
        guard holdsTask(delete.task) else { return unknownTask(delete.task, request, on: connection) }
        state.withLock { $0.tasks.removeAll { $0["id"] as? String == delete.task } }
        connection.deliver(F.frame(["type": "scheduled_task_deleted", "task": delete.task]))
        connection.deliver(F.ack(id: request.id))
      case .runScheduledTask(let run):
        connection.deliver(F.ack(id: request.id))
        if UserDefaults.standard.bool(forKey: "demoNotificationRun") {
          deliverNotificationRun(task: run.task, on: connection)
        }
      case .listMemories(let list):
        let index = state.withLock { $0.memory }.map { entry in entry.filter { $0.key != "content" } }
        connection.deliver(
          F.frame(["type": "memory_list", "id": id, "scope": scope(list.workspace, list.project), "memories": index]))
      case .readMemory(let read):
        guard var entry = state.withLock({ held in held.memory.first { $0["id"] as? String == read.memory } }) else {
          return unknownMemory(read.memory, request, on: connection)
        }
        entry["scope"] = scope(read.workspace, read.project)
        connection.deliver(F.frame(["type": "memory_content", "id": id, "entry": entry]))
      case .saveMemory(let save):
        if let memory = save.memory, !holdsMemory(memory) { return unknownMemory(memory, request, on: connection) }
        let now = nowMilliseconds()
        var entry: Fields = state.withLock { held in
          var entry: Fields
          if let memory = save.memory, let index = held.memory.firstIndex(where: { $0["id"] as? String == memory }) {
            entry = held.memory.remove(at: index)
            entry["version"] = ((entry["version"] as? Int) ?? 0) + 1
          } else {
            held.created += 1
            entry = ["id": "m-new-\(held.created)", "created_at": now, "version": 1]
          }
          entry["summary"] = save.summary
          entry["content"] = save.content
          entry["local"] = save.local ?? (entry["local"] as? Bool ?? false)
          entry["updated_at"] = now
          entry["updated_by"] = ["kind": "user"] as Fields
          held.memory.insert(entry, at: 0)
          return entry
        }
        entry["scope"] = scope(save.workspace, save.project)
        connection.deliver(F.frame(["type": "memory_saved", "entry": entry]))
        connection.deliver(F.ack(id: request.id))
      case .deleteMemory(let delete):
        guard holdsMemory(delete.memory) else { return unknownMemory(delete.memory, request, on: connection) }
        state.withLock { $0.memory.removeAll { $0["id"] as? String == delete.memory } }
        connection.deliver(
          F.frame([
            "type": "memories_deleted", "scope": scope(delete.workspace, delete.project), "memories": [delete.memory],
          ]))
        connection.deliver(F.ack(id: request.id))
      case .deleteMemories(let delete):
        let ids = state.withLock { held in
          let ids = held.memory.compactMap { $0["id"] as? String }
          held.memory = []
          return ids
        }
        if !ids.isEmpty {
          connection.deliver(
            F.frame(["type": "memories_deleted", "scope": scope(delete.workspace, delete.project), "memories": ids]))
        }
        connection.deliver(F.ack(id: request.id))
      case .listOrphanedMemories:
        connection.deliver(F.frame(["type": "orphaned_memory_list", "id": id, "places": [Fields]()]))
      default:
        return false
      }
      return true
    }

    private static func change(_ task: String, _ fields: Fields) -> Fields? {
      state.withLock { held in
        guard let index = held.tasks.firstIndex(where: { $0["id"] as? String == task }) else { return nil }
        var record = held.tasks[index]
        for (key, value) in fields { record[key] = value }
        record["updated_at"] = max((record["updated_at"] as? Int ?? 0) + 1, nowMilliseconds())
        held.tasks[index] = record
        return record
      }
    }

    private static func json<Value: Encodable>(_ value: Value) -> any Sendable {
      let object = (try? JSONEncoder().encode(value)).flatMap { try? JSONSerialization.jsonObject(with: $0) }
      return object.map(sendable) ?? Fields()
    }

    /// A JSON value read by `JSONSerialization` as fixture fields.
    private static func sendable(_ value: Any) -> any Sendable {
      if let object = value as? [String: Any] { return object.mapValues(sendable) as Fields }
      if let array = value as? [Any] { return array.map(sendable) }
      if let text = value as? String { return text }
      if let number = value as? NSNumber {
        return CFGetTypeID(number) == CFBooleanGetTypeID() ? number.boolValue : number.intValue
      }
      return NSNull()
    }

    private static func holdsTask(_ id: String) -> Bool {
      state.withLock { held in held.tasks.contains { $0["id"] as? String == id } }
    }

    private static func holdsMemory(_ id: String) -> Bool {
      state.withLock { held in held.memory.contains { $0["id"] as? String == id } }
    }

    /// Refuses `request` as the daemon does a scheduled task it does not hold, naming it in `params`.
    private static func unknownTask(_ id: String, _ request: ControlInput.Request, on connection: ScriptedConnection)
      -> Bool
    {
      let error = F.error(
        id: request.id, code: "unknown_scheduled_task", message: "unknown scheduled task \(id)", params: ["task": id])
      connection.deliver(error)
      return true
    }

    /// Refuses `request` as the daemon does a memory entry it does not hold, naming it in `params`.
    private static func unknownMemory(_ id: String, _ request: ControlInput.Request, on connection: ScriptedConnection)
      -> Bool
    {
      let error = F.error(
        id: request.id, code: "unknown_memory", message: "the memory has no entry \(id)", params: ["memory": id])
      connection.deliver(error)
      return true
    }
  }
#endif
