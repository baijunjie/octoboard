#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import OctoboardTransport
  import SwiftUI
  import notify

  /// Two devices played by `ScriptedDaemon`, for running the app without a daemon and for screenshots: launched with
  /// `-demo YES`. Further arguments set the state shown: `-demoDevice <index>` selects a device, `-demoSession <id>`
  /// seeds the list selection and `-demoDetail YES` opens that detail. `-demoTaskNotification <id>` opens a task
  /// through the notification callback. `-demoPanel report|terminal|files|processes`
  /// opens one panel, `-demoConnection
  /// connecting|reconnecting|refused|disconnected|incompatible|olderDaemon` the first device's connection, and `-demoLanguage <tag>` the
  /// app and daemon language, `-demoDaemonLanguage <tag>` overrides only the daemon language,
  /// `-demoAccent <colour>` selects the app accent,
  /// `-demoPrompt trust|request|requests|handoff|taskRequest` a prompt the first device's daemon sends after its
  /// snapshot (`requests` two at once, `hostKey|deviceKey` a question of a connection, over the devices),
  /// `-demoSheet <name>` a dialog shown once, over the first device screen to appear
  /// (`sheet(_:client:navigation:)`), and `-demoArchive project|workspace` the archive view. `-demoRefuse <code>` refuses
  /// a new workspace, a session colour change, an account switch, a new account, a restore of file changes and a trusted
  /// folder's removal with that code (the trusted folder is there only with it). `-demoToast YES` shows a toast.
  /// `-demoContextEvents YES` lets a UI test change or delete a session (`followContextEvents`),
  /// `-demoSessionTurns YES` lets one change sessions when it asks (`followSessionTurns`),
  /// `-demoStill YES` keeps the session that otherwise turns between working and done as it starts (`playDeltas`),
  /// `-demoClipboard YES` copies to and pastes from a clipboard of the app's own, which starts with text and takes an
  /// image when a UI test asks (`followClipboardEvents`), and `-demoArchivedContexts YES` adds archived
  /// sessions under another. `DemoAcceptance` and `DemoQueue` name the arguments for states the ordinary data never
  /// reaches, further `-demoPrompt` values among them.
  /// Debug builds only.
  public enum DemoDevices {
    #if targetEnvironment(simulator)
      // A display-only route for the isolated, scripted laptop. It never has keys or contacts a real host.
      private static func directLaptop() -> Device {
        var device = Device(id: .init(rawValue: "laptop"), name: "MacBook Pro", user: "", host: "")
        let record: [String: Any] = [
          "origin": "wss://demo.invalid", "version": 1, "computerMax": 1, "clientMax": 1,
          "computer": Data(repeating: 1, count: 32).base64EncodedString(),
          "device": Data(repeating: 2, count: 32).base64EncodedString(),
          "room": Data(repeating: 3, count: 32).base64EncodedString(),
        ]
        device.direct = try? JSONDecoder().decode(
          DirectGrant.self, from: JSONSerialization.data(withJSONObject: record))
        return device
      }

      // Reset-based tests deliberately exercise the ordinary repository on the following non-demo launch.
      static var isolatedLaptop: Bool {
        let defaults = UserDefaults.standard
        return defaults.bool(forKey: "demo") && defaults.bool(forKey: "demoSavedLaptop")
          && !defaults.bool(forKey: "resetState")
      }

      @MainActor public static func simulatorModel(info: AppInfo) -> AppModel {
        let storage: any ClientSettingsStorage = isolatedLaptop ? MemoryStorage() : UserDefaultsStorage()
        return AppModel(info: info, storage: storage, authenticator: LaunchDevices.ownerAuthenticator())
      }

      struct OfflineConnector: RemoteHostConnector {
        func connect(to device: Device, credential: Credential, hostKey: HostKeyPolicy) async throws -> any RemoteHost {
          throw ConnectError.unreachable("Offline demo")
        }
      }
    #endif

    /// Whether `-demoSheet` has been shown: once, over the first device screen to appear, not again over each device
    /// shown later.
    @MainActor private static var sheetTaken = false

    /// The `-demoSheet` dialog's name the first time it is asked for, nil after.
    @MainActor
    static func takeSheetName() -> String? {
      guard !sheetTaken, let name = UserDefaults.standard.string(forKey: "demoSheet") else { return nil }
      sheetTaken = true
      return name
    }

    @MainActor
    public static func installIfRequested(into model: AppModel, arguments defaults: UserDefaults = .standard) {
      guard defaults.bool(forKey: "demo"), model.devices.devices.isEmpty else { return }
      let scenario = defaults.string(forKey: "demoConnection")
      if let accent = defaults.string(forKey: "demoAccent").flatMap(ClientSettings.Accent.init(rawValue:)) {
        model.clientSettings.settings.accent = accent
      }
      let appLanguage = defaults.string(forKey: "demoLanguage")
      if let appLanguage, ClientSettings.languages.contains(where: { $0.tag == appLanguage }) {
        model.clientSettings.settings.language = appLanguage
      }
      let language = defaults.string(forKey: "demoDaemonLanguage") ?? appLanguage
      let prompt = defaults.string(forKey: "demoPrompt")
      let pushFailure = defaults.bool(forKey: "demoPushFailure")
      let projectRows = pushFailure || defaults.bool(forKey: "demoProjectRows")
      let projects =
        projectRows
        ? laptopProjects.map { project in
          guard project["id"] as? String == "p-docs" else { return project }
          var project = project
          project["name"] = "Documentation for accessibility and localization contributors"
          return project
        } : laptopProjects
      var daemonSettings = laptopSettings(language: language, noAgents: defaults.bool(forKey: "demoNoAgents"))
      if defaults.bool(forKey: "demoNotificationRun") {
        daemonSettings["notify_session_waiting"] = false
        daemonSettings["notify_scheduled_task_failed"] = false
      }
      let settings = daemonSettings
      let composerWarning = defaults.bool(forKey: "demoComposerWarning")
      let snapshotDelay = defaults.integer(forKey: "demoSnapshotDelay")

      let answerPings: @Sendable (ScriptedConnection) -> Void = { connection in
        connection.setOnSend { request, connection in
          if request.body == .ping {
            connection.deliver(F.ack(id: nil))
          } else if request.body == .listScheduledTasks {
            connection.deliver(
              F.frame([
                "type": "scheduled_tasks_listed", "id": request.id.map { $0 as any Sendable } ?? NSNull(),
                "tasks": [F.Fields](), "time_zone": "UTC",
              ]))
          } else {
            DemoPanels.answer(request, on: connection)
          }
        }
        connection.setOnBrowse { request, connection in
          DemoFiles.answer(request, on: connection) { id in
            id == serverProject["id"] as? String ? serverProject["path"] as? String : nil
          }
        }
      }
      // The laptop also answers what Settings, account usage and the processes overview ask.
      let answerRequests: @Sendable (ScriptedConnection) -> Void = { connection in
        connection.setOnSend { request, connection in
          if request.body == .ping {
            connection.deliver(F.ack(id: nil))
          } else if pushFailure, request.body == ProjectGit.push("p-docs") {
            let output = "remote: permission denied"
            connection.deliver(
              F.error(
                id: request.id, code: "git_push_failed", message: "Git could not push this branch: \(output)",
                params: ["detail": output]))
          } else if pushFailure, request.body == ProjectGit.push("p-octoboard") {
            let checks = (1...80).map { "pre-push: check \($0) passed" }
            let output =
              (checks + [
                "lint failed", "\tsrc/a.ts", "", "summary: 1 check failed",
                "error: failed to push some refs to 'origin'",
              ]).joined(separator: "\n")
            connection.deliver(
              F.error(
                id: request.id, code: "git_push_failed", message: "Git could not push this branch: \(output)",
                params: ["detail": output]))
          } else if projectRows, request.body == GitRetry.request("p-website") {
            let status = demoGitStatus(project: "p-website", branch: "main")
            connection.deliver(F.frame(["type": "project_git_status", "status": status]))
            connection.deliver(
              F.frame([
                "type": "project_git_rechecked", "id": request.id.map { $0 as any Sendable } ?? NSNull(),
                "status": status,
              ]))
          } else if !DemoClientDialogs.answer(request, on: connection)
            && !DemoAcceptance.answer(request, on: connection)
            && !DemoQuestions.answer(request, on: connection) && !DemoPanels.answer(request, on: connection)
            && !DemoTerminalOutput.answer(request, on: connection) && !DemoRecords.answer(request, on: connection)
            && !DemoQueue.answer(request, on: connection)
            && !DemoTasksAndMemory.answer(request, on: connection)
            && !DemoExtensions.answer(request, on: connection)
          {
            DemoSettingsData.reply(request, on: connection)
          }
        }
        connection.setOnBrowse { request, connection in
          if DemoAcceptance.answer(request, on: connection) { return }
          DemoFiles.answer(request, on: connection, projectPath: DemoRecords.projectPath)
        }
      }
      let laptop = ScriptedLink(
        deviceID: "laptop", version: StoreDemo.report == nil ? "0.2.1" : "0.3.0",
        retryDelay: .seconds(scenario == "refused" ? 1 : 600)
      ) { connection in
        guard scenario != "connecting" else { return }
        DemoTasksAndMemory.reset()
        DemoExtensions.reset()
        DemoQueue.reset()
        DemoRecords.reset(
          workspaces: laptopWorkspaces, projects: projects, sessions: laptopSessions,
          settings: F.settings(settings))
        answerRequests(connection)
        @Sendable func deliverSnapshot() {
          connection.deliver(laptopSnapshot(projects: projects, settings: settings, projectRows: projectRows))
          DemoSettingsData.deliver(on: connection)
          if composerWarning {
            connection.deliver(
              F.frame([
                "type": "session_notice", "session": "s-sidebar", "code": "message_not_sent",
                "params": ["agent": "Claude Code"], "message": "Claude Code did not send the message.",
              ]))
          }
          if let notice = DemoAcceptance.warningNotice { connection.deliver(F.frame(notice)) }
        }
        if snapshotDelay > 0 {
          Task {
            try? await Task.sleep(for: .seconds(snapshotDelay))
            deliverSnapshot()
          }
        } else {
          deliverSnapshot()
        }
        @Sendable func deliverPrompt() {
          switch prompt {
          case "trust":
            connection.deliver(
              F.frame([
                "type": "trust_prompt", "session": "s-site", "agent": "claude", "project": "p-website",
                "path": "/home/dev/website", "trust_dir": "/home/dev",
              ]))
          case "request", "requests":
            for (index, project) in ["p-website", "p-docs"].prefix(prompt == "requests" ? 2 : 1).enumerated() {
              connection.deliver(
                F.frame([
                  "type": "session_request", "request_id": index == 0 ? "q-1" : "q-1-next", "session": "s-coord",
                  "action": "start", "kind": "project", "workspace": "c-octo", "project": project, "agent": "claude",
                  "target": NSNull(), "owner": "s-coord", "reopened_owners": [String](), "account": NSNull(),
                  "conversation": NSNull(), "branches": [String](), "compatibility": F.Fields(),
                  "requested_at": now + index,
                ]))
            }
          case "taskRequest":
            connection.deliver(
              F.frame([
                "type": "session_request", "request_id": "q-3", "session": "s-coord",
                "action": "create_scheduled_task", "kind": "project", "workspace": "c-octo",
                "project": "p-octoboard", "agent": "claude", "target": NSNull(), "owner": NSNull(),
                "reopened_owners": [String](), "account": NSNull(), "conversation": NSNull(),
                "branches": [String](), "compatibility": F.Fields(), "prompt": "Renew the signing certificate",
                "scheduled_task": [
                  "launch": ["title": "Certificate renewal", "compatibility": F.Fields()] as F.Fields,
                  "schedule": [
                    "kind": "yearly", "month": 3, "day": 15, "time": ["hour": 9, "minute": 0] as F.Fields,
                  ] as F.Fields,
                  "enabled": true, "catch_up_hours": 72,
                ] as F.Fields,
                "requested_at": now,
              ]))
          case "handoff":
            connection.deliver(
              F.frame([
                "type": "session_request", "request_id": "q-2", "session": "s-coord", "action": "handoff",
                "kind": "project", "workspace": "c-octo", "project": "p-octoboard", "agent": "codex",
                "target": "s-sidebar", "owner": NSNull(), "reopened_owners": [String](), "account": NSNull(),
                "conversation": NSNull(), "branches": ["feat/sidebar"], "compatibility": F.Fields(),
                "requested_at": now,
              ]))
          default:
            if let request = DemoAcceptance.prompt(prompt) { connection.deliver(request) }
          }
        }
        let promptDelay = DemoAcceptance.promptDelay
        if promptDelay > 0 {
          Task {
            try? await Task.sleep(for: .seconds(promptDelay))
            deliverPrompt()
          }
        } else {
          deliverPrompt()
        }
      }
      let emptyServer = defaults.bool(forKey: "demoEmptyServer")
      let server = ScriptedLink(deviceID: "server", version: StoreDemo.report == nil ? "0.1.0" : "0.3.0") {
        connection in
        connection.deliver(serverSnapshot(empty: emptyServer))
        answerPings(connection)
      }
      switch scenario {
      case "incompatible", "olderDaemon":
        // Every attempt is refused: opening the device from its row tries again.
        let older = scenario == "olderDaemon"
        laptop.failNextAttempts(
          Array(
            repeating: .generationMismatch(
              daemon: DaemonVersion(
                daemonVersion: older ? "0.2.5" : "0.9.0", generation: ProtocolGeneration.current + (older ? -1 : 1)),
              appGeneration: ProtocolGeneration.current), count: 20))
      case "disconnected":
        laptop.failNextAttempts([.authenticationFailed(detail: "Permission denied (publickey,password).")])
      default:
        break
      }
      let terminalScenario = defaults.string(forKey: "demoTerminal")
      let watching = terminalScenario == "watching"
      let promptScenario = terminalScenario.flatMap(DemoTerminalOutput.Prompt.init(rawValue:))
      let answered: @Sendable (String) -> Void = { [weak laptop] target in
        if let upsert = DemoRecords.setStatus("working", of: target) { laptop?.current?.deliver(upsert) }
      }
      laptop.setTerminals { target, query in
        DemoTerminalOutput.open(
          target, query: query, watching: watching, prompt: target == "s-sidebar" ? promptScenario : nil
        ) { answered(target) }
      }
      server.setTerminals { target, query in DemoTerminalOutput.open(target, query: query, watching: watching) }
      for link in [laptop, server] { link.setLoopback(DemoLoopback.open) }
      #if targetEnvironment(simulator)
        // Give the scripted client a saved counterpart for the next launch's password prompt.
        if isolatedLaptop { model.saved.demoLaptop = laptop }
        if isolatedLaptop, defaults.bool(forKey: "demoDirectLaptop") {
          model.saved.save(directLaptop())
        } else if isolatedLaptop, let names = StoreDemo.computers {
          for (id, name, host) in [("laptop", names[0], "orbit.local"), ("server", names[1], "forge.local")] {
            model.saved.save(
              Device(
                id: .init(rawValue: id), name: name, user: "atlas", host: host,
                fingerprint: "SHA256:DemoAtlasHostFingerprintOnly000000000000000",
                authentication: .deviceKey, deviceKey: .init(file: "authorized_keys", mark: "atlas-demo")))
          }
        }
        if defaults.bool(forKey: "demoSavedLaptop"), defaults.bool(forKey: "resetState") || isolatedLaptop,
          model.saved.problem == nil, model.saved.device(clientID: "laptop") == nil
        {
          model.saved.save(
            Device(
              id: .init(rawValue: "laptop"), name: StoreDemo.report == nil ? "MacBook Pro" : "Orbit",
              user: StoreDemo.report == nil ? "test" : "atlas",
              host: StoreDemo.report == nil ? "127.0.0.1" : "orbit.local",
              port: StoreDemo.report == nil ? 1 : 22))
        }
      #endif
      if prompt == "hostKey" || prompt == "deviceKey" {
        let device = Device(id: .init(rawValue: "asking"), name: "Mac Studio", user: "dev", host: "studio.local")
        Task {
          if prompt == "hostKey" {
            _ = await model.saved.confirmHostKey(
              fingerprint: "SHA256:0123456789abcdefghijklmnopqrstuvwxyzABCDEFG", for: device)
          } else {
            _ = await model.saved.offerDeviceKey(file: "~/.ssh/authorized_keys", mark: "octoboard-demo", for: device)
          }
        }
      }
      let first = model.devices.add(
        id: "laptop",
        name: model.saved.device(clientID: "laptop")?.displayName
          ?? (StoreDemo.report == nil ? "MacBook Pro" : "Orbit"), link: laptop)
      // Register before the first snapshot and its notice, even if the terminal has not appeared yet.
      if composerWarning || DemoAcceptance.warningNotice != nil { _ = DeviceTerminals.of(first) }
      model.devices.add(id: "server", name: StoreDemo.computers?[1] ?? "Build server", link: server)

      if scenario == "reconnecting" || scenario == "refused" {
        Task {
          try? await Task.sleep(for: .seconds(1))
          laptop.failNextAttempts([
            scenario == "refused" ? .keyRefused : .unreachable(detail: "The network connection was lost.")
          ])
          laptop.dropCurrent(.unreachable(detail: "The network connection was lost."))
        }
      } else if scenario == nil && snapshotDelay == 0 && !defaults.bool(forKey: "demoStill") {
        playDeltas(on: laptop)
      }
      if defaults.bool(forKey: "demoContextEvents") { followContextEvents(on: laptop) }
      DemoClientDialogs.follow(laptop)
      if defaults.bool(forKey: "demoSessionTurns") { followSessionTurns(on: laptop, client: first) }
      #if os(iOS)
        if PasteClipboard.demo != nil { followClipboardEvents() }
      #endif

      var navigation = NavigationState()
      navigation.workspaceID = "c-octo"
      if let session = defaults.string(forKey: "demoSession"),
        let record = laptopSessions.first(where: { $0["id"] as? String == session }),
        let workspace = record["workspace_id"] as? String
      {
        navigation.workspaceID = workspace
        navigation.selectedSessions[workspace] = session
        if let project = record["project_id"] as? String {
          navigation.owner = .project(project)
        } else {
          navigation.owner = .hubSession(session)
        }
      }
      if let name = defaults.string(forKey: "demoPanel"), let panel = PanelKind(rawValue: name) {
        navigation.togglePanel(panel)
      }
      switch defaults.string(forKey: "demoArchive") {
      case "project": navigation.archive = .project("p-octoboard")
      case "workspace": navigation.archive = .workspace("c-octo")
      default: break
      }
      let index = defaults.integer(forKey: "demoDevice")
      if defaults.object(forKey: "demoDevice") != nil, model.devices.devices.indices.contains(index) {
        model.showSessionList(model.devices.devices[index])
        if index == 0, defaults.bool(forKey: "demoDetail") {
          navigation.detailSession = navigation.selectedSession
        }
      }
      model.navigation[first.id] = navigation
      if defaults.bool(forKey: "demoStoreDevices") { model.homeTab = .devices }
      if defaults.bool(forKey: "demoOpenDevice") { model.openDevice(first) }
      if let task = defaults.string(forKey: "demoTaskNotification") {
        model.notifications.onOpenTask(first.id, task)
      }
    }

    private typealias F = ProtocolFixtures

    private static let minute = 60_000
    private static let now = 1_763_600_000_000

    private static func laptopSnapshot(projects: [F.Fields], settings: F.Fields, projectRows: Bool) -> String {
      F.snapshot(
        workspaces: laptopWorkspaces, projects: projects, sessions: laptopSessions,
        shellTerminals: [
          F.shellTerminal(id: "t-1", project: "p-octoboard").merging(["busy": DemoAcceptance.busyTerminal]) { $1 }
        ],
        providers: DemoAccounts.providers,
        settings: settings,
        attachments: ["max_bytes": 100 * 1024 * 1024, "max_part_bytes": 1024 * 1024],
        messageQueues: DemoQueue.initial, heldMessages: DemoQueue.initialHeld,
        gitStatuses: projectRows ? projectRowGitStatuses : [])
    }

    private static var projectRowGitStatuses: [F.Fields] {
      [
        demoGitStatus(project: "p-octoboard", branch: "main"),
        demoGitStatus(
          project: "p-docs", branch: "docs/accessibility-and-localization/contributor-guide", activity: "checking"),
        demoGitStatus(project: "p-website", missingGit: true),
      ]
    }

    private static func demoGitStatus(
      project: String, branch: String? = nil, activity: String = "idle", missingGit: Bool = false
    ) -> F.Fields {
      var status: F.Fields = [
        "project": project, "repository": true, "detached": false, "ahead": 0, "behind": 0, "activity": activity,
      ]
      if let branch {
        status["branch"] = branch
        if DemoAcceptance.pullNeedsMerge { status["upstream"] = "origin/\(branch)" }
      }
      if missingGit {
        status["error"] = "git: command not found"
        status["error_code"] = GitRetry.binaryNotFoundCode
      }
      return status
    }

    private static func laptopSettings(language: String?, noAgents: Bool) -> F.Fields {
      [
        "interface_language": language.map { $0 as any Sendable } ?? NSNull(),
        "added_agents": noAgents ? [String]() as any Sendable : NSNull(),
      ]
    }

    private static let laptopWorkspaces: [F.Fields] = [
      F.workspace(
        id: "c-octo", name: StoreDemo.report == nil ? "Octoboard" : "Atlas", createdAt: 1,
        UserDefaults.standard.bool(forKey: "demoStoredWorkspaceAgent")
          ? ["launch": ["grok": ["model": "grok-standard", "compatibility": F.Fields()] as F.Fields]] : [:]),

      F.workspace(id: "c-home", name: "Personal", createdAt: 2),
    ]

    private static let laptopProjects: [F.Fields] = [
      F.project(
        id: "p-octoboard", workspace: "c-octo",
        name: UserDefaults.standard.string(forKey: "demoSessionProjectName") ?? "octoboard",
        ["remote_url": "git@github.com:example/octoboard.git"]),
      F.project(id: "p-website", workspace: "c-octo", name: "website"),
      F.project(id: "p-docs", workspace: "c-octo", name: "docs", ["pinned": true]),
      F.project(id: "p-daemon", workspace: "c-octo", name: "daemon-tools"),
      F.project(id: "p-notes", workspace: "c-home", name: "notes"),
    ]

    private static let hubSessionScenario = UserDefaults.standard.string(forKey: "demoHubSession")
    private static let laptopSessions: [F.Fields] =
      (baseSessions + storeSessions + projectRowChildren + archivedContexts).map(
        DemoQuestions.asking
      ).map(StoreDemo.localize)
      .map { record in
        if record["id"] as? String == "s-sidebar", let notices = DemoAcceptance.standingNotices {
          return F.merged(record, ["standing_notices": notices])
        }
        guard record["id"] as? String == "s-sidebar",
          let scenario = UserDefaults.standard.string(forKey: "demoSkippedItems"),
          ["legacy", "single", "multiple"].contains(scenario)
        else { return record }
        var items: [F.Fields] = [["kind": "skill", "name": "commit", "reason": "name_repeated"]]
        var params = ["agent": "Codex"]
        var notices: [F.Fields] = []
        if scenario != "legacy" {
          items[0]["source"] = ["place": "project", "agent": "Claude Code"]
          items[0]["kept"] = ["place": "library", "plugin": "Toolkit"]
          params["kind"] = scenario == "multiple" ? "mixed" : "skill"
          params["count"] = "1"
        }
        if scenario == "multiple" {
          notices.append([
            "code": "future_notice", "params": [String: String](), "message": "An earlier notice.", "at": 1,
          ])
          items += [
            [
              "kind": "command", "name": "commit", "reason": "name_repeated",
              "source": ["place": "library"], "kept": ["place": "user", "agent": "Claude Code"],
            ],
            [
              "kind": "agent", "name": "review", "reason": "holds_name_taken", "other": "commit",
              "source": ["place": "user", "agent": "Codex", "plugin": "Tools"],
            ],
            ["kind": "future_kind", "name": "preview", "reason": "future_reason", "detail": "Permission denied"],
          ]
          params["count"] = String(items.count + 2)
          params["more"] = "2"
        }
        notices.append([
          "code": "items_skipped", "params": params, "message": "Some items were left out of this session.",
          "at": 2, "skipped": items,
        ])
        return F.merged(record, ["standing_notices": notices])
      }

    private static let projectRowChildren: [F.Fields] = {
      guard UserDefaults.standard.bool(forKey: "demoProjectRows") else { return [] }
      let child: F.Fields = ["has_conversation": true, "bound_to": "s-lead", "role": "worker"]
      return [
        F.session(
          id: "s-routing", workspace: "c-octo", project: "p-octoboard", title: "检查路由",
          status: "idle", startedAt: now - 41 * minute, child),
        F.session(
          id: "s-restore", workspace: "c-octo", project: "p-octoboard", title: "确认切换项目后是否保留上次打开的会话和滚动位置",
          status: "waiting_user", startedAt: now - 42 * minute, child),
        F.session(
          id: "s-gesture", workspace: "c-octo", project: "p-octoboard", title: "排查侧滑返回手势冲突",
          status: "interrupted", startedAt: now - 43 * minute, child),
      ]
    }()

    /// Archived sessions under the ordinary one, for `-demoArchivedContexts YES`: a size without a window under a long
    /// title, and an unknown size.
    private static let archivedContexts: [F.Fields] = {
      guard UserDefaults.standard.bool(forKey: "demoArchivedContexts") else { return [] }
      return [
        F.session(
          id: "s-old-child", workspace: "c-octo", project: "p-octoboard",
          title: "Compare every sidebar layout against the desktop window", status: "archived",
          startedAt: now - 890 * minute,
          [
            "has_conversation": true, "bound_to": "s-old", "ended_at": now - 850 * minute,
            "context": ["tokens": 57_300] as F.Fields,
          ]),
        F.session(
          id: "s-old-unknown", workspace: "c-octo", project: "p-octoboard", title: "Check the icons",
          status: "archived", startedAt: now - 880 * minute,
          ["has_conversation": true, "bound_to": "s-old", "ended_at": now - 860 * minute]),
      ]
    }()

    private static let storeSessions: [F.Fields] = StoreDemo.tasks.enumerated().map { index, title in
      F.session(
        id: "store-\(index)", workspace: "c-octo", project: index == 0 ? "p-daemon" : "p-website",
        title: title, status: index == 0 ? "working" : "idle", startedAt: now - (index + 1) * minute,
        ["agent": "codex", "has_conversation": true, "bound_to": "s-coord"])
    }

    private static let baseSessions: [F.Fields] = [
      F.session(
        id: "s-coord", workspace: "c-octo", title: "Coordinate the iOS app",
        status: hubSessionScenario == "working" ? "working" : "idle",
        startedAt: now - 90 * minute,
        [
          "default_title": "Coordinate the iOS app",
          "has_conversation": hubSessionScenario != "unused",
          "agent": hubSessionScenario == nil ? "claude" : "codex",
          "send_mode": "when_idle",
          "colour": "blue",
          "context": ["tokens": 248_000, "window": 1_000_000, "used_percent": 25] as F.Fields,
        ]),
      F.session(
        id: "s-sidebar", workspace: "c-octo", project: "p-octoboard",
        title: UserDefaults.standard.string(forKey: "demoChangeSessionTitle") ?? "Review the iOS sidebar",
        status: UserDefaults.standard.string(forKey: "demoChangeSessionStatus") ?? "waiting_user",
        startedAt: now - 20 * minute,
        [
          "has_conversation": true, "branches": ["feat/sidebar"],
          "context": ["tokens": 132_450, "window": 200_000, "used_percent": 66] as F.Fields,
        ]),
      F.session(
        id: "s-sync", workspace: "c-octo", project: "p-octoboard", title: "Implement state sync",
        status: "working", startedAt: now - 40 * minute,
        [
          "has_conversation": true, "bound_to": "s-lead", "agent": "codex", "branches": ["feat/state-sync"],
          "context": ["tokens": 231_000, "window": 258_400, "used_percent": 89] as F.Fields,
        ]),
      F.session(
        id: "s-lead", workspace: "c-octo", project: "p-octoboard", title: "Lead the navigation milestone",
        status: "idle", startedAt: now - 45 * minute,
        ["has_conversation": true, "context": ["tokens": 57_300] as F.Fields]),
      F.session(
        id: "s-release", workspace: "c-octo", project: "p-octoboard", title: "Fix the release workflow",
        status: "idle", startedAt: now - 60 * minute, ["has_conversation": true]),
      F.session(
        id: "s-old", workspace: "c-octo", project: "p-octoboard", title: "Old investigation", status: "archived",
        startedAt: now - 900 * minute,
        [
          "locked": true, "ended_at": now - 840 * minute, "observed_model": "claude-sonnet-5-5",
          "observed_effort": "medium",
          "context": ["tokens": 162_000, "window": 200_000, "used_percent": 81] as F.Fields,
        ]),
      F.session(
        id: "s-site", workspace: "c-octo", project: "p-website", title: "Update the features page", status: "idle",
        startedAt: now - 30 * minute, ["context": ["tokens": 0] as F.Fields]),
      F.session(
        id: "s-docs", workspace: "c-octo", project: "p-docs", title: "Rewrite the setup guide",
        status: "interrupted", startedAt: now - 300 * minute,
        [
          "has_conversation": true,
          "context": ["tokens": 1_004_000, "window": 1_000_000, "used_percent": 100] as F.Fields,
        ]),
      F.session(
        id: "s-tools", workspace: "c-octo", project: "p-daemon", title: "Profile the daemon", status: "archived",
        startedAt: now - 2000 * minute),
      F.session(
        id: "s-notes", workspace: "c-home", project: "p-notes", title: "Tidy the reading list", status: "idle",
        startedAt: now - 10 * minute, ["paused": true, "has_conversation": true]),
    ]

    private static let serverProject = F.project(id: "p-infra", workspace: "c-ci", name: "infra")

    private static func serverSnapshot(empty: Bool) -> String {
      F.snapshot(
        workspaces: [F.workspace(id: "c-ci", name: "Infrastructure", createdAt: 1)],
        projects: [serverProject],
        sessions: empty
          ? []
          : [
            F.session(
              id: "s-deploy", workspace: "c-ci", project: "p-infra", title: "Watch the deploy agents",
              status: "dormant",
              startedAt: now - 15 * minute, ["has_conversation": true]),
            F.session(
              id: "s-runner", workspace: "c-ci", project: "p-infra", title: "Upgrade the runners",
              status: "interrupted",
              startedAt: now - 200 * minute, ["has_conversation": true]),
          ],
        providers: [F.provider(id: "claude", label: "Claude Code")],
        settings: empty ? ["added_agents": [String]()] : [:])
    }

    /// Changes or deletes the sidebar session when a UI test posts the Darwin notification, so the test decides what is
    /// open at that moment.
    private static func followContextEvents(on daemon: ScriptedLink) {
      let events: [(name: String, frame: @Sendable () -> String?)] = [
        ("dev.octoboard.demo.context.grow", { DemoRecords.setContext(tokens: 170_000, percent: 85, of: "s-sidebar") }),
        ("dev.octoboard.demo.context.clear", { DemoRecords.clearContext(of: "s-sidebar") }),
        ("dev.octoboard.demo.context.delete", { DemoRecords.delete(session: "s-sidebar") }),
      ]
      for event in events {
        var token: Int32 = 0
        notify_register_dispatch(event.name, &token, .main) { _ in
          if let frame = event.frame() { daemon.current?.deliver(frame) }
        }
      }
    }

    /// Changes sessions each time a UI test posts the Darwin notification `dev.octoboard.demo.sessions.turn`, and posts
    /// `dev.octoboard.demo.sessions.turned` once the app has taken the change: a session turns between working and
    /// done, and every waiting session stops waiting or, the next time, waits again.
    private static func followSessionTurns(on daemon: ScriptedLink, client: DeviceClient) {
      let turns = SessionTurns(daemon: daemon, client: client)
      var token: Int32 = 0
      notify_register_dispatch("dev.octoboard.demo.sessions.turn", &token, .main) { _ in
        Task { @MainActor in
          await turns.turn()
          notify_post("dev.octoboard.demo.sessions.turned")
        }
      }
    }

    @MainActor private final class SessionTurns {
      private let daemon: ScriptedLink
      private let client: DeviceClient
      private var stopped: [String] = []

      nonisolated init(daemon: ScriptedLink, client: DeviceClient) {
        self.daemon = daemon
        self.client = client
      }

      func turn() async {
        let waiting = client.store.sessions.values.filter { $0.status == .waitingUser }.map(\.id)
        for id in waiting.isEmpty ? stopped : waiting {
          deliver(DemoRecords.setStatus(waiting.isEmpty ? "waiting_user" : "working", of: id))
        }
        stopped = waiting
        // Frames are taken in order, so the last one shows that all of them were.
        let before = client.store.sessions["s-release"]?.status
        deliver(DemoRecords.setStatus(before == .working ? "idle" : "working", of: "s-release"))
        while client.store.sessions["s-release"]?.status == before { try? await Task.sleep(for: .milliseconds(10)) }
      }

      private func deliver(_ frame: String?) {
        if let frame { daemon.current?.deliver(frame) }
      }
    }

    #if os(iOS)
      /// Changes only the private demo clipboard, including while an import sheet is open.
      private static func followClipboardEvents() {
        var token: Int32 = 0
        notify_register_dispatch("dev.octoboard.demo.clipboard.empty", &token, .main) { _ in
          PasteClipboard.demo?.items = []
        }
        notify_register_dispatch("dev.octoboard.demo.clipboard.link", &token, .main) { _ in
          PasteClipboard.demo?.string = "octoboard+ssh://ops@build.invalid:2200"
        }
        notify_register_dispatch("dev.octoboard.demo.clipboard.image", &token, .main) { _ in
          let size = CGSize(width: 8, height: 8)
          PasteClipboard.demo?.image = UIGraphicsImageRenderer(size: size).image { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(origin: .zero, size: size))
          }
        }
      }
    #endif

    /// Moves a session between working and done every few seconds, as another client's work would.
    private static func playDeltas(on daemon: ScriptedLink) {
      Task {
        var working = true
        while true {
          try? await Task.sleep(for: .seconds(4))
          working.toggle()
          daemon.current?.deliver(
            F.sessionUpserted(
              F.session(
                id: "s-release", workspace: "c-octo", project: "p-octoboard", title: "Fix the release workflow",
                status: working ? "working" : "idle", startedAt: now - 60 * minute, ["has_conversation": true])))
        }
      }
    }

    /// The dialog `-demoSheet` names, over the first device: `newSession`, `newProjectSession`, `newProjectWorker`,
    /// `handoff`, `switchAccount`, `changeModel`, `newWorkspace`, `editWorkspace`, `addProject`, `editProject`, `removeProject`,
    /// `processes`, `workspaceMemory`, `projectMemory`.
    @MainActor
    static func sheet(
      _ name: String, client: DeviceClient, navigation: Binding<NavigationState>
    ) -> SheetRoute? {
      let store = client.store
      let session = store.sessions["s-sidebar"]
      let project = store.projects["p-octoboard"]
      let workspace = store.workspaces["c-octo"]
      switch name {
      case "newSession":
        return SessionDialogs.newSession(
          client: client, navigation: navigation, workspace: "c-octo", project: nil, owner: nil)
      case "newProjectSession":
        return SessionDialogs.newSession(
          client: client, navigation: navigation, workspace: "c-octo", project: "p-octoboard", owner: nil)
      case "newProjectWorker":
        return SessionDialogs.newSession(
          client: client, navigation: navigation, workspace: "c-octo", project: "p-octoboard", owner: "s-coord")
      case "handoff": return session.map { SessionChangeDialogs.handoff(client: client, session: $0) }
      case "switchAccount": return session.map { SessionChangeDialogs.switchAccount(client: client, session: $0) }
      case "changeModel": return session.map { SessionChangeDialogs.changeModel(client: client, session: $0) }
      case "newWorkspace": return WorkspaceDialogs.newWorkspace(client: client, navigation: navigation)
      case "editWorkspace":
        return workspace.map { stored in
          var workspace = stored
          if UserDefaults.standard.bool(forKey: "demoWorkspaceAvatar") {
            workspace.icon = WorkspaceForm.avatarURL(png: DemoRepo.png(width: 64, height: 64))
          }
          return WorkspaceDialogs.edit(client: client, workspace: workspace, navigation: navigation)
        }
      case "addProject": return ProjectDialogs.add(client: client, workspace: "c-octo")
      case "editProject": return project.map { ProjectDialogs.edit(client: client, project: $0) }
      case "workspaceMemory":
        return workspace.map { MemoryDialogs.workspace(client: client, navigation: navigation, workspace: $0) }
      case "projectMemory":
        return project.map { MemoryDialogs.project(client: client, navigation: navigation, project: $0) }
      case "processes":
        return ActivityDialogs.processes(
          client: client, navigation: navigation, counts: nil)
      case "removeProject":
        return project.map { ProjectDialogs.remove(client: client, project: $0, navigation: navigation) }
      default: return nil
      }
    }
  }
#endif
