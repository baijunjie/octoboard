#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import SwiftUI

  /// States of the demo laptop that its ordinary data never reaches, each asked for by a launch argument:
  /// - `-demoSkills loading|failed|empty|listed`: Claude Code names skills with `/`, and its list stays out, is refused,
  ///   holds nothing or holds two skills.
  /// - `-demoUnknownFailure report|files|viewer|models`: that panel's or the viewer's read, or a form's reading of an
  ///   agent's models, fails with a code this build does not know; `notice` puts a standing notice nesting such a failure
  ///   on `s-sidebar`.
  /// - `-demoStandingNotice models|draft|several`: `s-sidebar` stands with one notice, of agents running on their
  ///   starter's model or of a draft the agent may still hold aside, or with those two and a third.
  /// - `-demoSentWithDraft YES`: a message went into `s-sidebar` together with a draft, a warning whose alert hands the
  ///   draft back.
  /// - `-demoUsedUpAccount YES`: the Claude Code account Work has reached its session limit.
  /// - `-demoReportImages YES`: the coordinator's report is one page of images, those a page may show and those it may
  ///   not.
  /// - `-demoReportLinks YES`: the coordinator's report is one page with a link in each kind of Markdown block.
  /// - `-demoPrompt connector|rules|pluginServer|switch`: a session's request to create a connector, to change a
  ///   plugin's rules, to change the settings of a plugin's MCP server, or to switch a session to the account Work.
  /// - `-demoPrompt connectorSignIn`: a request to sign in to Docs.
  /// - `-demoPrompt taskEnable|taskDisable|taskRun`: a request to enable, disable or run a scheduled task.
  /// - `-demoPull needsMerge`: every project with a git status has an upstream, and a pull finds the branch diverged
  ///   from it. `-demoGitDelay <seconds>` answers a pull and a restore that much later, and `-demoRefuse <code>`
  ///   refuses a restore with that code.
  /// - `-demoPromptDelay <seconds>`: the `-demoPrompt` arrives that long after the snapshot.
  /// - `-demoBusyTerminal YES`: the terminal of octoboard runs something.
  /// - `-demoHoldLinks YES`: an address the app opens is shown in a toast, and the app is not left for it.
  enum DemoAcceptance {
    private typealias F = ProtocolFixtures

    private static var skills: String? { UserDefaults.standard.string(forKey: "demoSkills") }
    private static var unknownFailure: String? { UserDefaults.standard.string(forKey: "demoUnknownFailure") }
    private static var standingNotice: String? { UserDefaults.standard.string(forKey: "demoStandingNotice") }
    static var usedUpAccount: Bool { UserDefaults.standard.bool(forKey: "demoUsedUpAccount") }

    /// How a message names one of Claude Code's skills; nil without `-demoSkills`.
    static var skillMention: ProtocolFixtures.Fields? { skills == nil ? nil : ["prefix": "/", "anywhere": false] }

    static var pullNeedsMerge: Bool { UserDefaults.standard.string(forKey: "demoPull") == "needsMerge" }
    static var promptDelay: Int { UserDefaults.standard.integer(forKey: "demoPromptDelay") }
    static var busyTerminal: Bool { UserDefaults.standard.bool(forKey: "demoBusyTerminal") }

    /// Delivers `frame` after `-demoGitDelay`.
    private static func deliverGit(_ frame: String, on connection: ScriptedConnection) {
      let delay = UserDefaults.standard.integer(forKey: "demoGitDelay")
      guard delay > 0 else { return connection.deliver(frame) }
      Task {
        try? await Task.sleep(for: .seconds(delay))
        connection.deliver(frame)
      }
    }

    // MARK: Requests

    /// Answers a request one of the arguments decides, and the user's answer to a session's request, which then stops
    /// waiting with nothing an approval would start carried out; false for any other.
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .pullProjectBranch(let pull):
        guard pullNeedsMerge else { return false }
        let outcome: F.Fields =
          pull.merge == true ? ["kind": "merged"] : ["kind": "needs_merge", "ahead": 2, "behind": 3]
        deliverGit(
          F.frame([
            "type": "project_branch_pulled", "id": request.id.map { $0 as any Sendable } ?? NSNull(),
            "outcome": outcome,
          ]), on: connection)
        return true
      case .restoreProjectChanges:
        if let code = UserDefaults.standard.string(forKey: "demoRefuse") {
          deliverGit(F.error(id: request.id, code: code, message: "Refused."), on: connection)
        } else {
          deliverGit(F.ack(id: request.id), on: connection)
        }
        return true
      case .answerSessionRequest(let answer):
        if DemoLibraryRequests.answer(request, on: connection) { return true }
        connection.deliver(F.ack(id: request.id))
        connection.deliver(
          F.frame([
            "type": "session_request_closed", "request_id": answer.requestId,
            "reason": answer.approve ? "approved" : "refused",
          ]))
        return true
      case .listSessionSkills(let list):
        guard let skills else { return false }
        switch skills {
        case "loading": break
        case "failed": connection.deliver(unknown(id: request.id))
        default:
          let listed: [F.Fields] =
            skills == "listed"
            ? [["name": "review", "description": "Reviews a diff"], ["name": "release-notes"]] : []
          connection.deliver(
            F.frame([
              "type": "session_skills_listed", "id": request.id.map { $0 as any Sendable } ?? NSNull(),
              "session": list.session, "skills": listed,
            ]))
        }
        return true
      case .listPages where unknownFailure == "report", .listAgentModels where unknownFailure == "models":
        connection.deliver(unknown(id: request.id))
        return true
      default:
        return false
      }
    }

    /// As `answer`, for the Files panel and the viewer.
    static func answer(_ request: ControlInput.BrowseRequest, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .listProjectDir where unknownFailure == "files", .readProjectFile where unknownFailure == "viewer":
        connection.deliver(unknown(id: request.id))
        return true
      default:
        return false
      }
    }

    private static func unknown(id: String?) -> String {
      F.error(id: id, code: "future_failure", message: "The future part stopped.")
    }

    /// The standing notices `-demoStandingNotice` or `-demoUnknownFailure notice` gives `s-sidebar`; nil without them.
    static var standingNotices: [ProtocolFixtures.Fields]? {
      switch standingNotice {
      case "models": return [modelsNotice]
      case "draft": return [draftNotice]
      case "several":
        return [
          modelsNotice,
          [
            "code": "account_sign_in_unconfirmed",
            "params": ["agent": "Claude Code", "agent_id": "claude", "account": "Work"],
            "message": "The account was logged out when last read.", "at": 2,
          ],
          draftNotice,
        ]
      default: break
      }
      guard unknownFailure == "notice" else { return nil }
      return [
        [
          "code": "launch_enhancements_unavailable",
          "params": ["agent": "Claude Code", "reason_code": "future_failure", "reason": "The future part stopped."],
          "message": "The launch additions could not be prepared.", "at": 1,
        ]
      ]
    }

    private static let modelsNotice: ProtocolFixtures.Fields = [
      "code": "agent_models_unmatched",
      "params": ["agent": "Codex", "agents": "reviewer (opus), kit:security (sonnet)"],
      "message": "No model matches the ones these agents ask for.", "at": 1,
    ]

    private static let draftNotice: ProtocolFixtures.Fields = [
      "code": "draft_save_unconfirmed", "params": ["agent": "Claude Code", "message": "none"],
      "message": "A draft may still be held aside.", "at": 3,
    ]

    /// The notice `-demoSentWithDraft` sends after the snapshot; nil without it.
    static var warningNotice: ProtocolFixtures.Fields? {
      guard UserDefaults.standard.bool(forKey: "demoSentWithDraft") else { return nil }
      return [
        "type": "session_notice", "session": "s-sidebar", "code": "message_sent_with_draft",
        "params": ["agent": "Claude Code", "detail": "Check the changelog too"], "message": "Sent with the draft.",
      ]
    }

    /// The params of a refusal with `code`: a used-up account's name its window and when it resets.
    static func refusalParams(_ code: String) -> [String: String] {
      guard code == "account_quota_exhausted" else { return ["account": "Work"] }
      return [
        "account": "Work", "agent": "Claude Code", "window": "session", "window_kind": "session",
        "window_minutes": "300", "model_weekly": "false", "resets_at": String(nowMilliseconds() + 150 * 60_000),
      ]
    }

    // MARK: Report

    /// An image by URL, one in a callout by reference definition, and the sources a page may not load.
    static var imagePage: ProtocolFixtures.Fields {
      let png = "data:image/png;base64,\(DemoRepo.png(width: 120, height: 72).base64EncodedString())"
      func markdown(_ text: String) -> F.Fields { ["type": "markdown", "text": text] }
      return [
        "title": "Images",
        "body": [
          markdown("![Inline image](\(png))"),
          ["type": "callout", "tone": "info", "text": "![Callout image][shot]\n\n[shot]: \(png)"] as F.Fields,
          markdown("![External image](https://example.com/image.png)"),
          markdown("![Local image](/home/dev/image.png)"),
          markdown("![Vector image](data:image/svg+xml;base64,PHN2Zy8+)"),
          markdown("![Binary image](data:application/octet-stream;base64,AAAA)"),
        ],
      ]
    }

    /// A link in a paragraph, a list, a quote and a table, each to an address of its own.
    static var linksPage: ProtocolFixtures.Fields {
      let text = """
        A paragraph with [the paragraph link](https://example.com/paragraph).

        - A list item with [the list link](https://example.com/list)

        > A quote with [the quote link](https://example.com/quote)

        | Where | Link |
        |---|---|
        | A table | [the table link](https://example.com/table) |
        """
      return ["title": "Links", "body": [["type": "markdown", "text": text] as F.Fields]]
    }

    // MARK: Prompts

    static let requestID = "q-acceptance"
    /// The session that makes the requests.
    static let requester = "s-coord"

    /// The request `-demoPrompt` names, where it is one of this file's or of `DemoLibraryRequests`.
    static func prompt(_ name: String?) -> String? {
      switch name {
      case "connectorSignIn":
        return request(
          "sign_in_connector", ["extension": ["extension": "docs", "kind": "connector", "name": "Docs"] as F.Fields])
      case "taskEnable", "taskDisable", "taskRun":
        let run = name == "taskRun"
        var task: F.Fields = ["task": "t-deps"]
        if !run { task["enabled"] = name == "taskEnable" }
        return request(
          run ? "run_scheduled_task" : "set_scheduled_task_enabled",
          ["scheduled_task": task, "project": "p-octoboard", "kind": "project"])
      case "connector":
        let server: F.Fields = [
          "type": "local", "command": "npx", "args": ["-y", "docs-mcp"],
          "env": [
            "DOCS_REGION": ["kind": "plain", "text": "eu"] as F.Fields,
            "DOCS_TOKEN": ["kind": "secret", "set": false] as F.Fields,
          ] as F.Fields,
        ]
        return request(
          "create_connector",
          [
            "extension": [
              "name": "docs", "description": "Searches the documentation", "connector": server,
              "rules": [["session_kinds": "both"] as F.Fields],
            ] as F.Fields
          ])
      case "rules":
        return request(
          "set_extension_rules",
          [
            "extension": [
              "extension": "x-swift", "name": "swift-tools", "kind": "plugin", "marketplace_name": "Acme tools",
              "rules": [F.Fields](),
            ] as F.Fields
          ])
      case "pluginServer":
        return request(
          "update_plugin_server",
          [
            "extension": [
              "extension": "x-swift", "name": "swift-tools", "server": "swift-docs",
              "plugin_server": [
                "variables": ["DOCS_ROOT": ["kind": "plain", "text": "/srv/docs"] as F.Fields] as F.Fields,
                "env": F.Fields(),
              ] as F.Fields,
            ] as F.Fields
          ])
      case "switch":
        return request("switch", ["target": "s-sidebar", "account": "w1", "project": "p-octoboard", "kind": "project"])
      default:
        return DemoLibraryRequests.prompt(name)
      }
    }

    static func request(_ action: String, _ fields: ProtocolFixtures.Fields) -> String {
      let base: F.Fields = [
        "type": "session_request", "request_id": requestID, "session": requester, "action": action,
        "kind": "hub", "workspace": "c-octo", "project": NSNull(), "agent": "claude", "target": NSNull(),
        "owner": NSNull(), "reopened_owners": [String](), "account": NSNull(), "conversation": NSNull(),
        "branches": [String](), "compatibility": F.Fields(), "requested_at": nowMilliseconds(),
      ]
      return F.frame(F.merged(base, fields))
    }
  }

  extension View {
    /// Shows in `toasts` each address opened under this view, in place of opening it, with `-demoHoldLinks YES`.
    @ViewBuilder public func demoHoldingLinks(in toasts: ToastCenter) -> some View {
      let defaults = UserDefaults.standard
      if defaults.bool(forKey: "demo") && defaults.bool(forKey: "demoHoldLinks") {
        environment(
          \.openURL,
          OpenURLAction { url in
            toasts.show(kind: "demo-held-link", url.absoluteString)
            return .handled
          })
      } else {
        self
      }
    }
  }
#endif
