#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import OctoboardTransport
  import SwiftUI

  /// Two devices played by `ScriptedDaemon`, for running the app without a daemon and for screenshots: launched with
  /// `-demo YES`. Further arguments set the state shown: `-demoDevice <index>` selects a device, `-demoSession <id>` a
  /// session, `-demoOverlay sidebar|report|terminal|files|processes` what floats in a narrow window, `-demoPanels
  /// files,processes` the panels open and shown in a wide one, `-demoConnection
  /// connecting|reconnecting|disconnected|incompatible` the first device's connection, and `-demoLanguage <tag>` the
  /// language its daemon holds, `-demoPrompt trust|request|handoff|taskRequest` a prompt the first device's daemon
  /// sends after its snapshot, `-demoSheet <name>` a dialog shown once, over the first device screen to appear
  /// (`sheet(_:client:navigation:)`), and `-demoFocus project` / `-demoArchive project|console` the sidebar's focus
  /// mode or the archive view, `-demoRefuse <code>` a new console, an account switch, a new account and a trusted
  /// folder's removal refused with that code (the trusted folder is there only with it), `-demoToast YES` a toast,
  /// `-demoView conversation|terminal` the view the selected session is switched to and `-demoOpenCalls <call ids>` its
  /// conversation's tool call cards shown open. Debug builds only.
  public enum DemoDevices {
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
      let language = defaults.string(forKey: "demoLanguage")
      let prompt = defaults.string(forKey: "demoPrompt")

      let answerPings: @Sendable (ScriptedConnection) -> Void = { connection in
        connection.setOnSend { request, connection in
          if request.body == .ping {
            connection.deliver(F.ack(id: nil))
          } else if !DemoConversation.answer(request, on: connection) {
            DemoPanels.answer(request, on: connection)
          }
        }
        connection.setOnBrowse { request, connection in DemoPanels.answer(request, on: connection) }
      }
      // The laptop also answers what Settings, the quota panel and the processes overview ask.
      let answerRequests: @Sendable (ScriptedConnection) -> Void = { connection in
        connection.setOnSend { request, connection in
          if request.body == .ping {
            connection.deliver(F.ack(id: nil))
          } else if !DemoConversation.answer(request, on: connection)
            && !DemoPanels.answer(request, on: connection)
            && !DemoTerminalOutput.answer(request, on: connection) && !DemoRecords.answer(request, on: connection)
            && !DemoQueue.answer(request, on: connection)
            && !DemoTasksAndMemory.answer(request, on: connection)
            && !DemoExtensions.answer(request, on: connection)
          {
            DemoSettingsData.reply(request, on: connection)
          }
        }
        connection.setOnBrowse { request, connection in DemoPanels.answer(request, on: connection) }
      }
      let laptop = ScriptedLink(deviceID: "laptop", version: "0.2.1", retryDelay: .seconds(600)) { connection in
        guard scenario != "connecting" else { return }
        DemoTasksAndMemory.reset()
        DemoExtensions.reset()
        DemoQueue.reset()
        DemoRecords.reset(
          consoles: laptopConsoles, projects: laptopProjects, sessions: laptopSessions,
          settings: F.settings(laptopSettings(language: language)))
        connection.deliver(laptopSnapshot(language: language))
        DemoSettingsData.deliver(on: connection)
        answerRequests(connection)
        switch prompt {
        case "trust":
          connection.deliver(
            F.frame([
              "type": "trust_prompt", "session": "s-site", "agent": "claude", "project": "p-website",
              "path": "/home/dev/website", "trust_dir": "/home/dev",
            ]))
        case "request":
          connection.deliver(
            F.frame([
              "type": "session_request", "request_id": "q-1", "session": "s-coord", "action": "start",
              "kind": "project", "console": "c-octo", "project": "p-website", "agent": "claude",
              "target": NSNull(), "owner": "s-coord", "reopened_owners": [String](), "account": NSNull(),
              "conversation": NSNull(), "branches": [String](), "compatibility": F.Fields(),
              "requested_at": now,
            ]))
        case "taskRequest":
          connection.deliver(
            F.frame([
              "type": "session_request", "request_id": "q-3", "session": "s-coord",
              "action": "create_scheduled_task", "kind": "project", "console": "c-octo",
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
              "kind": "project", "console": "c-octo", "project": "p-octoboard", "agent": "codex",
              "target": "s-sidebar", "owner": NSNull(), "reopened_owners": [String](), "account": NSNull(),
              "conversation": NSNull(), "branches": ["feat/sidebar"], "compatibility": F.Fields(),
              "requested_at": now,
            ]))
        default:
          break
        }
      }
      let server = ScriptedLink(deviceID: "server") { connection in
        connection.deliver(serverSnapshot)
        answerPings(connection)
      }
      switch scenario {
      case "incompatible":
        laptop.failNextAttempts([
          .generationMismatch(
            daemon: DaemonVersion(daemonVersion: "0.9.0", generation: ProtocolGeneration.current + 1),
            appGeneration: ProtocolGeneration.current)
        ])
      case "disconnected":
        laptop.failNextAttempts([.authenticationFailed(detail: "Permission denied (publickey,password).")])
      default:
        break
      }
      let watching = defaults.string(forKey: "demoTerminal") == "watching"
      for link in [laptop, server] {
        link.setTerminals { target, query in DemoTerminalOutput.open(target, query: query, watching: watching) }
      }
      let first = model.devices.add(id: "laptop", name: "MacBook Pro", link: laptop)
      if let calls = defaults.string(forKey: "demoOpenCalls") {
        // Tool call cards of the demo conversation shown open, by call id.
        let session = defaults.string(forKey: "demoSession") ?? "s-sidebar"
        DeviceConversations.of(first).conversation(session).expanded = Set(
          calls.split(separator: ",").map { "call:\($0)" })
      }
      if let view = defaults.string(forKey: "demoView").flatMap(SessionViewMode.init(stored:)) {
        SessionViewChoices.shared.choose(
          view, device: first.id, session: defaults.string(forKey: "demoSession") ?? "s-sidebar")
      }
      model.devices.add(id: "server", name: "Build server", link: server)

      if scenario == "reconnecting" {
        Task {
          try? await Task.sleep(for: .seconds(1))
          laptop.failNextAttempts([.unreachable(detail: "The network connection was lost.")])
          laptop.dropCurrent(.unreachable(detail: "The network connection was lost."))
        }
      } else if scenario == nil {
        playDeltas(on: laptop)
      }

      var navigation = NavigationState()
      navigation.consoleID = "c-octo"
      navigation.selectedSessions = ["c-octo": defaults.string(forKey: "demoSession") ?? "s-sidebar"]
      navigation.owner =
        navigation.selectedSession == "s-coord" ? .consoleSession("s-coord") : .project("p-octoboard")
      navigation.overlay =
        switch defaults.string(forKey: "demoOverlay") {
        case "sidebar": .sidebar
        case let name?: PanelKind(rawValue: name).map { .panel($0) }
        default: nil
        }
      if let panels = defaults.string(forKey: "demoPanels"), let owner = navigation.owner {
        navigation.stacks[owner.kind] = panels.split(separator: ",").compactMap { PanelKind(rawValue: String($0)) }
        // Shown as well where the window is too narrow to dock them beside the sidebar and float over the session.
        navigation.floatingGroupRevealed = true
      }
      switch defaults.string(forKey: "demoFocus") {
      case "project": navigation.currentFocus = .project("p-octoboard")
      default: break
      }
      switch defaults.string(forKey: "demoArchive") {
      case "project": navigation.archive = .project("p-octoboard")
      case "console": navigation.archive = .console("c-octo")
      default: break
      }
      model.navigation[first.id] = navigation
      let index = defaults.integer(forKey: "demoDevice")
      if defaults.object(forKey: "demoDevice") != nil, model.devices.devices.indices.contains(index) {
        model.devices.selectedID = model.devices.devices[index].id
      }
    }

    private typealias F = ProtocolFixtures

    private static let minute = 60_000
    private static let now = 1_763_600_000_000

    private static func laptopSnapshot(language: String?) -> String {
      F.snapshot(
        consoles: laptopConsoles, projects: laptopProjects, sessions: laptopSessions,
        shellTerminals: [F.shellTerminal(id: "t-1", project: "p-octoboard")],
        providers: DemoAccounts.providers,
        settings: laptopSettings(language: language),
        attachments: ["max_bytes": 100 * 1024 * 1024, "max_part_bytes": 1024 * 1024],
        messageQueues: DemoQueue.initial)
    }

    private static func laptopSettings(language: String?) -> F.Fields {
      ["interface_language": language.map { $0 as any Sendable } ?? NSNull()]
    }

    private static let laptopConsoles: [F.Fields] = [
      F.console(id: "c-octo", name: "Octoboard", createdAt: 1),
      F.console(id: "c-home", name: "Personal", createdAt: 2),
    ]

    private static let laptopProjects: [F.Fields] = [
      F.project(id: "p-octoboard", console: "c-octo", name: "octoboard"),
      F.project(id: "p-website", console: "c-octo", name: "website"),
      F.project(id: "p-docs", console: "c-octo", name: "docs", ["pinned": true]),
      F.project(id: "p-daemon", console: "c-octo", name: "daemon-tools"),
      F.project(id: "p-notes", console: "c-home", name: "notes"),
    ]

    private static let laptopSessions: [F.Fields] = [
      F.session(
        id: "s-coord", console: "c-octo", title: "Coordinate the iOS app", status: "idle",
        startedAt: now - 90 * minute, ["has_conversation": true, "send_mode": "when_idle"]),
      F.session(
        id: "s-sidebar", console: "c-octo", project: "p-octoboard", title: "Review the iOS sidebar",
        status: "waiting_user", startedAt: now - 20 * minute,
        ["has_conversation": true, "branches": ["feat/sidebar"], "interaction": DemoConversation.permission]),
      F.session(
        id: "s-sync", console: "c-octo", project: "p-octoboard", title: "Implement state sync",
        status: "working", startedAt: now - 40 * minute,
        ["has_conversation": true, "bound_to": "s-lead", "agent": "codex", "branches": ["feat/state-sync"]]),
      F.session(
        id: "s-lead", console: "c-octo", project: "p-octoboard", title: "Lead the navigation milestone",
        status: "idle", startedAt: now - 45 * minute, ["has_conversation": true]),
      F.session(
        id: "s-release", console: "c-octo", project: "p-octoboard", title: "Fix the release workflow",
        status: "idle", startedAt: now - 60 * minute, ["has_conversation": true]),
      F.session(
        id: "s-old", console: "c-octo", project: "p-octoboard", title: "Old investigation", status: "archived",
        startedAt: now - 900 * minute),
      F.session(
        id: "s-site", console: "c-octo", project: "p-website", title: "Update the features page", status: "idle",
        startedAt: now - 30 * minute),
      F.session(
        id: "s-docs", console: "c-octo", project: "p-docs", title: "Rewrite the setup guide",
        status: "interrupted", startedAt: now - 300 * minute, ["has_conversation": true]),
      F.session(
        id: "s-tools", console: "c-octo", project: "p-daemon", title: "Profile the daemon", status: "archived",
        startedAt: now - 2000 * minute),
      F.session(
        id: "s-notes", console: "c-home", project: "p-notes", title: "Tidy the reading list", status: "idle",
        startedAt: now - 10 * minute, ["paused": true, "has_conversation": true]),
    ]

    private static let serverSnapshot = F.snapshot(
      consoles: [F.console(id: "c-ci", name: "Infrastructure", createdAt: 1)],
      projects: [F.project(id: "p-infra", console: "c-ci", name: "infra")],
      sessions: [
        F.session(
          id: "s-deploy", console: "c-ci", project: "p-infra", title: "Watch the deploy agents", status: "dormant",
          startedAt: now - 15 * minute, ["has_conversation": true]),
        F.session(
          id: "s-runner", console: "c-ci", project: "p-infra", title: "Upgrade the runners", status: "interrupted",
          startedAt: now - 200 * minute, ["has_conversation": true]),
      ],
      providers: [F.provider(id: "claude", label: "Claude Code")])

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
                id: "s-release", console: "c-octo", project: "p-octoboard", title: "Fix the release workflow",
                status: working ? "working" : "idle", startedAt: now - 60 * minute, ["has_conversation": true])))
        }
      }
    }

    /// The dialog `-demoSheet` names, over the first device: `newSession`, `newProjectSession`, `handoff`,
    /// `switchAccount`, `changeModel`, `newConsole`, `editConsole`, `addProject`, `editProject`, `removeProject`,
    /// `quotas`, `processes`, `scheduledTasks`, `scheduledTask`, `scheduledTaskScript`, `consoleMemory`, `projectMemory`; `settings`, or
    /// `settings:<section>` (a `SettingsSection` raw value) for Settings opened at that section, and `addAgent` for Agent
    /// accounts with the Add agent dialog in front.
    @MainActor
    static func sheet(
      _ name: String, client: DeviceClient, navigation: Binding<NavigationState>
    ) -> SheetRoute? {
      let store = client.store
      let session = store.sessions["s-sidebar"]
      let project = store.projects["p-octoboard"]
      let console = store.consoles["c-octo"]
      if name == "settings" { return SettingsDialogs.settings(client: client) }
      if name == "addAgent" { return SettingsDialogs.settings(client: client, section: .accounts, addAgent: true) }
      if name.hasPrefix("settings:") {
        let section = SettingsSection(rawValue: String(name.dropFirst("settings:".count)))
        return SettingsDialogs.settings(client: client, section: section)
      }
      switch name {
      case "newSession":
        return SessionDialogs.newSession(
          client: client, navigation: navigation, console: "c-octo", project: nil, owner: nil)
      case "newProjectSession":
        return SessionDialogs.newSession(
          client: client, navigation: navigation, console: "c-octo", project: "p-octoboard", owner: nil)
      case "handoff": return session.map { SessionChangeDialogs.handoff(client: client, session: $0) }
      case "switchAccount": return session.map { SessionChangeDialogs.switchAccount(client: client, session: $0) }
      case "changeModel": return session.map { SessionChangeDialogs.changeModel(client: client, session: $0) }
      case "newConsole": return ConsoleDialogs.newConsole(client: client, navigation: navigation)
      case "editConsole":
        return console.map { ConsoleDialogs.edit(client: client, console: $0, navigation: navigation) }
      case "addProject": return ProjectDialogs.add(client: client, console: "c-octo")
      case "editProject": return project.map { ProjectDialogs.edit(client: client, project: $0) }
      case "quotas": return ActivityDialogs.quotas(client: client, session: "s-sidebar")
      case "scheduledTasks": return ScheduledTaskDialogs.page(client: client, navigation: navigation)
      case "scheduledTask": return ScheduledTaskDialogs.page(client: client, navigation: navigation, task: "t-deps")
      case "scheduledTaskScript":
        return ScheduledTaskDialogs.page(client: client, navigation: navigation, task: "t-ci")
      case "consoleMemory": return console.map { MemoryDialogs.console(client: client, console: $0) }
      case "projectMemory": return project.map { MemoryDialogs.project(client: client, project: $0) }
      case "processes":
        return ActivityDialogs.processes(
          client: client, navigation: navigation, layout: PaneLayout(narrow: true), counts: nil)
      case "removeProject":
        return project.map { ProjectDialogs.remove(client: client, project: $0, navigation: navigation) }
      default: return nil
      }
    }
  }
#endif
