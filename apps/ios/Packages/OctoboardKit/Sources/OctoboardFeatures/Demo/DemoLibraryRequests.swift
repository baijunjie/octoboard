#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// A session's requests to change the extension library that name a sign-in with OAuth. Further values of
  /// `-demoPrompt`:
  /// - `oauthConnector`: to create a remote connector with an OAuth client, whose secret is still to be filled in.
  /// - `oauthConnectorChange`: to replace the server of the connector `docs`, keeping the secret it holds.
  /// - `oauthPluginServer`: to have Octoboard sign in to a plugin's MCP server.
  ///
  /// With `-demoShowAnswer YES`, an answer to one of these or to `rules` also becomes the requesting session's title,
  /// so that a UI test reads what the app sent; any other answer only closes the request (`DemoAcceptance`). The title
  /// says no more than which request was approved or refused: an answer with anything else in it is said to be
  /// unexpected, without its content. Every value here is made up.
  enum DemoLibraryRequests {
    private typealias F = ProtocolFixtures

    /// What a client must never show: the daemon puts no secret's value on the wire, so one that did would be at fault.
    private static let secret = "demo-secret-value"
    /// The requests whose answer `-demoShowAnswer` shows.
    private static let shown: Set = ["oauthConnector", "oauthConnectorChange", "oauthPluginServer", "rules"]

    static func prompt(_ name: String?) -> String? {
      switch name {
      case "oauthConnector":
        return DemoAcceptance.request(
          "create_connector",
          [
            "extension": [
              "name": "team-docs", "description": "Searches the team's documentation", "connector": server(set: false),
              "rules": [["session_kinds": "both"] as F.Fields],
            ] as F.Fields
          ])
      case "oauthConnectorChange":
        return DemoAcceptance.request(
          "update_connector",
          [
            "extension": [
              "extension": "x-docs", "kind": "connector", "name": "docs", "new_name": "team-docs",
              "connector": server(set: true),
            ] as F.Fields
          ])
      case "oauthPluginServer":
        return DemoAcceptance.request(
          "update_plugin_server",
          [
            "extension": [
              "extension": "x-swift", "kind": "plugin", "name": "swift-tools", "server": "swift-forums",
              "plugin_server": ["headers": F.Fields(), "oauth": client(set: false)] as F.Fields,
            ] as F.Fields
          ])
      default:
        return nil
      }
    }

    private static func server(set: Bool) -> F.Fields {
      [
        "type": "remote", "url": "https://docs.example.com/mcp", "transport": "streamable_http",
        "headers": ["X-Docs-Region": ["kind": "plain", "text": "eu"] as F.Fields] as F.Fields,
        "oauth": client(set: set),
      ]
    }

    private static func client(set: Bool) -> F.Fields {
      ["client_id": "demo-client", "client_secret": ["kind": "secret", "set": set, "value": secret] as F.Fields]
    }

    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      let defaults = UserDefaults.standard
      guard defaults.bool(forKey: "demoShowAnswer"), shown.contains(defaults.string(forKey: "demoPrompt") ?? ""),
        case .answerSessionRequest(let answer) = request.body,
        answer.requestId == DemoAcceptance.requestID
      else { return false }
      connection.deliver(
        F.frame([
          "type": "session_request_closed", "request_id": answer.requestId,
          "reason": answer.approve ? "approved" : "refused",
        ]))
      let bare = ControlInput.RequestBody.answerSessionRequest(
        .init(requestId: DemoAcceptance.requestID, approve: answer.approve))
      let encoder = JSONEncoder()
      encoder.outputFormatting = .sortedKeys
      let json = request.body == bare ? try? encoder.encode(bare) : nil
      let received = json.map { String(decoding: $0, as: UTF8.self) } ?? "Unexpected answer"
      let title = ControlInput.RequestBody.renameSession(.init(session: DemoAcceptance.requester, title: received))
      return DemoRecords.answer(ControlInput.Request(body: title, id: request.id), on: connection)
    }
  }
#endif
