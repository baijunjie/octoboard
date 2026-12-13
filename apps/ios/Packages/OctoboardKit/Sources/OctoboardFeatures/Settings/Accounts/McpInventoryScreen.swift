import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// An account's connectors and MCP servers, read through the agent's own CLI (`AccountMcpDialog.tsx`,
/// `AccountMcpInventory.tsx`). The last answer stays while a reading runs, which can take a minute. A server the
/// account signs in to with OAuth offers Sign in and Sign out: the agent's CLI runs on the daemon's host and opens the
/// authorization page there, so the phone shows that it is waiting and offers to cancel (`sign_in_account_mcp_server`
/// answers no address to open here). A server that can be copied into the library has Copy to Connectors
/// (`useServerCopy.tsx`): its definition is read from the account's configuration, one at a time, and the connector
/// editor opens filled in with it, saying where it came from; once created, a notice names the connector.
struct McpInventoryScreen: View {
  let client: DeviceClient
  var agent: String
  var account: String?
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts
  @State private var model: McpInventoryModel?
  /// The server whose definition is being read for Copy to Connectors, while it is.
  @State private var reading: String?
  @State private var copying: ServerCopy?

  /// A copy of an account's server the connector editor is open on.
  private struct ServerCopy: Identifiable {
    var name: String
    var server: ControlOutput.ConnectorServer
    var id: String { name }
  }

  var body: some View {
    Group {
      if let model {
        McpInventoryContent(
          model: model, agent: agent, providers: client.store.providers, reading: reading, copy: copy)
      } else {
        ProgressView()
      }
    }
    .navigationTitle(l.shared("settings.accounts.mcp.title"))
    .navigationBarTitleDisplayModeInline()
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button {
          model?.refresh()
        } label: {
          Image(systemName: "arrow.clockwise")
        }
        .disabled(model?.reading ?? true)
        .accessibilityLabel(l.shared("settings.accounts.mcp.refresh"))
      }
    }
    .task {
      if model == nil {
        let words = McpInventoryModel.Words(
          signInFailedTitle: l.shared("settings.accounts.mcp.server.signInFailedTitle"),
          signOutFailedTitle: l.shared("settings.accounts.mcp.server.signOutFailedTitle"),
          cancelFailedTitle: l.shared("settings.accounts.mcp.server.cancelFailedTitle")
        ) { [l] action, timedOut, server in
          l.shared(
            timedOut
              ? "settings.accounts.mcp.server.signInTimedOut"
              : action == .signIn
                ? "settings.accounts.mcp.server.signInFailed" : "settings.accounts.mcp.server.signOutFailed",
            server)
        }
        model = McpInventoryModel(client: client, agent: agent, account: account, words: words)
      }
      model?.start()
    }
    .sheet(item: $copying) { copy in
      ConnectorEditorSheet(
        client: client, editing: nil,
        start: ConnectorStart(
          draft: ConnectorDraft(name: copy.name, description: nil, server: copy.server),
          intro: l.shared("settings.accounts.mcp.copy.intro", l.isolated(copy.name))),
        onSaved: { created in
          copying = nil
          if let created {
            toasts?.show(kind: "extensions", l.shared("settings.accounts.mcp.copy.done", l.isolated(created.name)))
          }
        }, onClose: { copying = nil })
    }
  }

  /// Reads the server's definition, then opens the connector editor filled in with it; a failure is an error alert.
  private func copy(_ server: String) {
    guard reading == nil else { return }
    reading = server
    Task {
      do {
        if case .accountMcpServerRead(let read) = try await client.request(
          AccountRequests.mcpServerDefinition(agent: agent, account: account, server: server))
        {
          copying = ServerCopy(name: server, server: read.definition)
        }
      } catch {
        if case .daemon(let error)? = error as? RequestError {
          client.report(error, title: l.shared("settings.accounts.mcp.copy.failedTitle"))
        }
      }
      reading = nil
    }
  }
}

private struct McpInventoryContent: View {
  var model: McpInventoryModel
  var agent: String
  var providers: [ControlOutput.ProviderInfo]
  var reading: String?
  var copy: (String) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let agentName = l.providerLabel(agent, providers)
    List {
      switch model.answer {
      case nil:
        Section {
          HStack(spacing: 10) {
            ProgressView()
            Text(
              verbatim: model.slow
                ? l.shared("settings.accounts.mcp.readingSlow", l.isolated(agentName))
                : l.shared("settings.accounts.mcp.reading"))
          }
        }
      case .failure(let error)?:
        failure(
          title: l.shared("settings.accounts.mcp.failedTitle"), detail: error.map { l.sentence($0) },
          unworded: error.flatMap { l.unwordedText($0) }, retry: true)
      case .inventory(let inventory)?:
        if let unavailable = inventory.unavailable {
          unavailableSection(unavailable, agentName: agentName)
        } else {
          if model.reading {
            Section {
              HStack(spacing: 10) {
                ProgressView(); Text(verbatim: l.shared("settings.accounts.mcp.refreshing"))
              }
            }
          }
          connectors(inventory.connectors)
          servers(inventory.servers)
        }
      }
    }
  }

  private func failure(title: String, detail: String?, unworded: String? = nil, retry: Bool) -> some View {
    Section {
      Label {
        Text(verbatim: title)
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      if let detail { Footnote(text: detail) }
      FailureDetails(unworded)
      if retry {
        Button(l.shared("error.tryAgain")) { model.refresh() }.disabled(model.reading)
      }
    }
  }

  private func unavailableSection(_ unavailable: ControlOutput.McpInventoryUnavailable, agentName: String) -> some View
  {
    let reason = Self.reasonKey(unavailable.reason)
    return Section {
      Label {
        Text(verbatim: l.shared("settings.accounts.mcp.unavailable.\(reason).title", l.isolated(agentName)))
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      if reason != "failed" {
        Footnote(text: l.shared("settings.accounts.mcp.unavailable.\(reason).summary", l.isolated(agentName)))
      }
      Footnote(text: l.shared("settings.accounts.mcp.unavailable.\(reason).remedy", l.isolated(agentName)))
      FailureDetails(unavailable.detail)
      Button(l.shared("error.tryAgain")) { model.refresh() }.disabled(model.reading)
    }
  }

  /// A reason of a newer daemon's is worded as a failed reading.
  private static func reasonKey(_ reason: ControlOutput.McpInventoryFailure) -> String {
    switch reason {
    case .notSignedIn: "not_signed_in"
    case .cliMissing: "cli_missing"
    case .timedOut: "timed_out"
    default: "failed"
    }
  }

  @ViewBuilder
  private func connectors(_ connectors: [ControlOutput.PlatformConnector]) -> some View {
    Section {
      if connectors.isEmpty {
        Footnote(text: l.shared("settings.accounts.mcp.noConnectors"))
      }
      ForEach(connectors, id: \.id) { connector in
        VStack(alignment: .leading, spacing: 2) {
          HStack {
            Text(verbatim: connector.name)
            Spacer()
            Text(verbatim: connectorState(connector.state)).font(.footnote).foregroundStyle(.secondary)
          }
          if !connector.plugins.isEmpty {
            Footnote(
              text: l.shared("settings.accounts.mcp.fromPlugins", plugins(connector.plugins), connector.plugins.count))
          }
        }
      }
    } header: {
      Text(verbatim: l.shared("settings.accounts.mcp.connectors"))
    }
  }

  private func connectorState(_ state: ControlOutput.ConnectorState) -> String {
    switch state {
    case .connected: l.shared("settings.accounts.mcp.connector.connected")
    case .notConnected: l.shared("settings.accounts.mcp.connector.notConnected")
    default: l.shared("settings.accounts.mcp.state.unknown")
    }
  }

  private func plugins(_ names: [String]) -> String {
    l.isolatedList(names)
  }

  @ViewBuilder
  private func servers(_ servers: [ControlOutput.LocalMcpServer]) -> some View {
    Section {
      if servers.isEmpty {
        Footnote(text: l.shared("settings.accounts.mcp.noServers"))
      }
      ForEach(servers, id: \.name) { server in
        ServerRow(model: model, server: server, reading: reading, copy: copy)
      }
    } header: {
      Text(verbatim: l.shared("settings.accounts.mcp.servers"))
    }
  }
}

/// One local MCP server: its name, sign-in and runtime state, where it is and what brings it, and, for a server the
/// account signs in to with OAuth, Sign in or Sign out with Cancel while a sign-in waits; for one that can be copied,
/// Copy to Connectors, pending while its definition is read, other copies waiting meanwhile.
private struct ServerRow: View {
  var model: McpInventoryModel
  var server: ControlOutput.LocalMcpServer
  var reading: String?
  var copy: (String) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let run = model.runs[server.name]
    let waiting = run?.action == .signIn && run?.settling == false
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: server.name)
      HStack(spacing: 12) {
        Text(verbatim: signIn).font(.footnote)
        HStack(spacing: 4) {
          Text(verbatim: runtime).font(.footnote)
          // What the server said as it failed to start, in a mark's popover as the desktop's status mark holds it.
          if server.runtime == .failed {
            FailureMark(title: l.shared("settings.accounts.mcp.server.failedLabel"), detail: server.runtimeMessage)
          }
        }
      }
      .foregroundStyle(.secondary)
      if let origin = server.origin {
        Text(verbatim: origin).font(.caption).foregroundStyle(.secondary).environment(\.layoutDirection, .leftToRight)
      }
      if let plugin = server.plugin {
        Footnote(text: l.shared("settings.accounts.mcp.fromPlugins", l.isolated(plugin), 1))
      }
      if let tools = server.toolCount { Footnote(text: l.shared("settings.accounts.mcp.toolCount", tools)) }
      if waiting {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Footnote(text: l.shared("settings.accounts.mcp.server.waiting"))
        }
      }
      if server.copyable {
        Button {
          copy(server.name)
        } label: {
          Text(verbatim: l.shared("settings.accounts.mcp.copy.button")).pendingLabel(reading == server.name)
            .touchTarget()
        }
        .disabled(reading != nil)
        .buttonStyle(.bordered)
        .controlSize(.small)
        .accessibilityLabel(l.shared("settings.accounts.mcp.copy.label", l.isolated(server.name)))
      }
      if server.oauthSignIn {
        HStack {
          if waiting {
            Button {
              model.cancelSignIn(server.name)
            } label: {
              Text(verbatim: l.shared("common.cancel")).touchTarget()
            }
            .disabled(run?.cancelling == true)
            .accessibilityLabel(l.shared("settings.accounts.mcp.server.cancelSignInLabel", l.isolated(server.name)))
          }
          let signOut = run.map { $0.action == .signOut } ?? (server.signIn == .signedIn)
          Button {
            signOut ? model.signOut(server.name) : model.signIn(server.name)
          } label: {
            Text(
              verbatim: l.shared(
                signOut ? "settings.accounts.mcp.server.signOut" : "settings.accounts.mcp.server.signIn")
            )
            .touchTarget()
          }
          .disabled(run != nil)
          .accessibilityLabel(
            l.shared(
              signOut ? "settings.accounts.mcp.server.signOutLabel" : "settings.accounts.mcp.server.signInLabel",
              l.isolated(server.name)))
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
      }
    }
  }

  private var signIn: String {
    switch server.signIn {
    case .signedIn: l.shared("settings.accounts.mcp.server.signedIn")
    case .needsSignIn: l.shared("settings.accounts.mcp.server.needsSignIn")
    case .notNeeded: l.shared("settings.accounts.mcp.server.signInNotNeeded")
    default: l.shared("settings.accounts.mcp.state.unknownShort")
    }
  }

  private var runtime: String {
    switch server.runtime {
    case .running: l.shared("settings.accounts.mcp.server.running")
    case .failed: l.shared("settings.accounts.mcp.server.failed")
    default: l.shared("settings.accounts.mcp.state.unknownShort")
    }
  }
}
