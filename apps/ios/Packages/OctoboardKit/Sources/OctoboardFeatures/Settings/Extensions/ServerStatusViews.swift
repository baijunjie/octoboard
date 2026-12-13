import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension StatusTone {
  /// The badge's tint: none for the neutral tone, which reads in the secondary style.
  var tint: Color? {
    switch self {
    case .neutral: nil
    case .warning: .orange
    case .danger: .red
    case .accent: .accentColor
    case .success: .green
    }
  }
}

/// The one status of a connector's or plugin server's row, ported from the desktop window's `ServerStatusBadge.tsx`: a
/// badge with a disclosure chevron, a button named by the status and the server that opens the server's details
/// (`ServerDetailsSheet`). A connected server's number of tools follows it as a badge of its own, left out at none.
struct ServerStatusBadge: View {
  var server: LibraryServer
  var open: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let status = server.status
    let words = l.shared(status.wordsKey)
    // One group, so a line around it moves the badge and its tool count together; the count goes under the status
    // where the two do not fit side by side.
    FlowLayout(spacing: 6) {
      Button(action: open) {
        HStack(spacing: 2) {
          SoftBadge(words, tint: status.tone.tint, spinner: status == .signingIn)
          Image(systemName: "chevron.forward")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
        .touchTarget()
      }
      .buttonStyle(.plain)
      .accessibilityLabel(
        Text(verbatim: l.shared("settings.extensions.serverStatus.label", words, l.isolated(server.name))))
      if let tools = status.toolBadge {
        SoftBadge(l.shared("settings.accounts.mcp.toolCount", tools), style: .bordered)
      }
    }
  }
}

/// A server's Cancel while a sign-in waits on the daemon's computer and Sign out while signed in (held while a sign-in
/// waits), as `ConnectorWords.signInActions` offers them; a refusal is an error alert, but for a Cancel that comes after
/// the sign-in ended, which its own end answers. Sign out ends with a notice. Signing in is never offered: the sign-in
/// page returns to the daemon's computer, where it is done.
struct ServerSignInActions: View {
  let client: DeviceClient
  var server: LibraryServer
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts
  @State private var signingOut = false
  @State private var cancelling = false

  var body: some View {
    let actions = server.signInActions
    if actions.cancel || actions.signOut {
      FlowLayout(spacing: 8) {
        if actions.cancel {
          Button(action: cancel) {
            Text(verbatim: l.shared("common.cancel")).pendingLabel(cancelling).touchTarget()
          }
          .disabled(cancelling)
          .accessibilityLabel(
            Text(verbatim: l.shared("settings.extensions.connector.signIn.cancelLabel", l.isolated(server.name))))
        }
        if actions.signOut {
          Button(action: signOut) {
            Text(verbatim: l.shared("settings.extensions.connector.signIn.signOut"))
              .pendingLabel(signingOut || actions.signOutHeld)
              .touchTarget()
          }
          .disabled(signingOut || actions.signOutHeld)
          .accessibilityLabel(
            Text(verbatim: l.shared("settings.extensions.connector.signIn.signOutLabel", l.isolated(server.name))))
        }
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
    }
  }

  private func signOut() {
    guard !signingOut else { return }
    signingOut = true
    Task {
      do {
        _ = try await client.request(.signOutConnector(.init(extension: server.extension, server: server.server)))
        toasts?.show(
          kind: "extensions",
          l.shared("settings.extensions.connector.signIn.signedOutNotice", l.isolated(server.name)))
      } catch {
        client.report(
          error as? RequestError ?? .connectionLost,
          title: l.shared(
            server.pluginServer
              ? "settings.extensions.pluginServer.signIn.signOutFailedTitle"
              : "settings.extensions.connector.signIn.signOutFailedTitle"))
      }
      signingOut = false
    }
  }

  private func cancel() {
    guard !cancelling else { return }
    cancelling = true
    Task {
      do {
        _ = try await client.request(
          .cancelConnectorSignIn(.init(extension: server.extension, server: server.server)))
      } catch {
        let error = error as? RequestError ?? .connectionLost
        if !ConnectorWords.isSignInOver(error) {
          client.report(error, title: l.shared("settings.extensions.connector.signIn.cancelFailedTitle"))
        }
      }
      cancelling = false
    }
  }
}

/// The details of a connector's or plugin server's status, ported from the popover of the desktop window's
/// `ServerStatusBadge.tsx` as a sheet: every fact, not only the most pressing: that the server is off, a secret or
/// variables not set, the sign-in (waiting, since when, why it expired, or that sessions cannot use it until it is
/// signed in, which is done on the daemon's computer), the latest connection test with Test connection, the agents that
/// use their own server of its name instead, and Edit or Configure, which opens the editor in its place. Titled with
/// a plain name, the server's name heading its first group; a refused test is an alert over the sheet.
struct ServerDetailsSheet: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var server: LibraryServer
  var onConfigure: () -> Void
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var failure: DialogFailure?
  @State private var presence = SheetPresence()

  var body: some View {
    SheetFrame(title: l.app("settings.extensions.serverStatus.sheetTitle"), onClose: close) {
      Form {
        Section {
          Text(verbatim: server.name).font(.headline).accessibilityAddTraits(.isHeader)
        }
        facts
        if server.oauth { signInSection }
        ConnectionSection(
          client: client, library: library, server: server, presence: presence, failure: $failure)
        if !server.overriddenBy.isEmpty {
          Section {
            OverriddenLines(client: client, overriddenBy: server.overriddenBy)
          } header: {
            Text(verbatim: l.shared("settings.extensions.serverStatus.section.overridden"))
          }
        }
        if server.known {
          Section {
            Button(
              l.shared(
                server.pluginServer
                  ? "settings.extensions.pluginServer.configure" : "settings.extensions.connector.edit"
              ), action: configure)
          }
        }
      }
    }
    .sheetFailures($failure, presence: presence)
  }

  /// Close and Configure mark the details gone at once, so a failure that ends while they slide away, or once the editor
  /// is open in their place, is not said on them.
  private func close() {
    presence.gone()
    onClose()
  }

  private func configure() {
    presence.gone()
    onConfigure()
  }

  @ViewBuilder
  private var facts: some View {
    if server.off || server.secretNotSet || !server.missingVariables.isEmpty {
      Section {
        if server.off {
          Text(
            verbatim: l.shared(
              server.pluginServer
                ? "settings.extensions.serverStatus.disabled.pluginServer"
                : "settings.extensions.serverStatus.disabled.connector"))
        }
        if server.secretNotSet {
          Text(
            verbatim: l.shared(
              server.pluginServer
                ? "settings.extensions.pluginServer.secretNotSet" : "settings.extensions.connector.secretNotSet"))
        }
        if !server.missingVariables.isEmpty {
          Text(verbatim: MissingVariablesWords.text(server.missingVariables, pluginServer: server.pluginServer, l))
        }
      }
    }
  }

  /// Where the sign-in stands; Cancel and Sign out are the row's own.
  private var signInSection: some View {
    Section {
      if server.signingIn {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text(verbatim: l.shared("settings.extensions.connector.signIn.waiting"))
        }
        .accessibilityElement(children: .combine)
      } else {
        switch server.signInState {
        case .signedIn?:
          TimelineView(.periodic(from: .now, by: 30)) { context in
            Text(verbatim: signedIn(now: context.date))
          }
        case .expired?:
          Text(verbatim: l.shared(SignInWords.expiryKey(server.signIn, pluginServer: server.pluginServer)))
          if let error = server.signIn?.error, !error.isEmpty { DetailsDisclosure(text: error) }
          onDaemonComputer
        default:
          Text(verbatim: l.shared(SignInWords.signedOutKey(pluginServer: server.pluginServer)))
          onDaemonComputer
        }
      }
    } header: {
      Text(verbatim: l.shared("settings.extensions.serverStatus.section.signIn"))
    }
  }

  private var onDaemonComputer: some View {
    Footnote(
      text: l.app(
        server.pluginServer
          ? "settings.extensions.pluginServer.signIn.onDaemonComputer"
          : "settings.extensions.connector.signIn.onDaemonComputer"))
  }

  private func signedIn(now: Date) -> String {
    guard let at = server.signIn?.signedInAt else { return l.shared("settings.extensions.connector.signIn.signedIn") }
    return AgeWords.text(
      at, now: now, nowKey: "settings.extensions.connector.signIn.signedInNow",
      ageKey: "settings.extensions.connector.signIn.signedInAge", l)
  }
}

/// When something happened, as the details say it: under a minute ago as now (`nowKey`), else its age (`ageKey`).
enum AgeWords {
  @MainActor
  static func text(_ at: Int, now: Date, nowKey: String, ageKey: String, _ l: Localizer) -> String {
    if abs(now.timeIntervalSince(Date(epochMilliseconds: at))) < 60 { return l.shared(nowKey) }
    return l.shared(ageKey, RelativeTime.text(at, now: now, l))
  }
}

/// The variables a server names that the environment does not set, by name in a sentence that says where a value is
/// given instead: a connector's, or a plugin server's, whose Configure is named as a control.
enum MissingVariablesWords {
  @MainActor
  static func text(_ names: [String], pluginServer: Bool, _ l: Localizer) -> String {
    let variables = l.isolatedList(names)
    guard pluginServer else { return l.shared("settings.extensions.connector.missingVariables", variables) }
    return l.shared(
      "settings.extensions.pluginServer.missingVariables", variables,
      l.isolated(l.shared("settings.extensions.pluginServer.configure")))
  }
}

/// The connection section of a server's details, ported from the desktop window's `connectionTests.tsx`: its heading
/// with when the latest test ended at its end, then the result alone in a badge with the tools a connected server
/// listed beside it, the short account of why in the app's words, and the server's or the system's own words as a
/// diagnostic. While a test runs it says so, announced; where none has run, it says so. Test connection runs one now; a
/// refusal is an alert over the details (`failure`) while they are up, else said as `SheetPresence` says.
private struct ConnectionSection: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var server: LibraryServer
  let presence: SheetPresence
  @Binding var failure: DialogFailure?
  @Environment(\.localizer) private var l

  var body: some View {
    let running = library.testing.contains(server.key)
    Section {
      if running {
        Text(verbatim: l.shared("settings.extensions.connection.testing"))
      } else if let connection = server.connection {
        ConnectionLine(connection: connection)
      } else {
        Text(verbatim: l.shared("settings.extensions.serverStatus.notTestedYet"))
      }
      Button(action: test) {
        Text(verbatim: l.shared("settings.extensions.connection.test")).pendingLabel(running)
      }
      .disabled(running)
    } header: {
      HStack(alignment: .firstTextBaseline) {
        Text(verbatim: l.shared("settings.extensions.serverStatus.section.connection"))
        Spacer()
        if let connection = server.connection, !running {
          TimelineView(.periodic(from: .now, by: 30)) { context in
            Text(verbatim: tested(connection.at, now: context.date)).textCase(nil)
          }
        }
      }
    }
    // Said as a test starts, wherever focus is: the line that says so replaces the result.
    .onChange(of: running) { _, now in
      if now { AccessibilityNotification.Announcement(l.shared("settings.extensions.connection.testing")).post() }
    }
  }

  private func tested(_ at: Int, now: Date) -> String {
    AgeWords.text(
      at, now: now, nowKey: "settings.extensions.connection.testedNow",
      ageKey: "settings.extensions.connection.testedAge", l)
  }

  private func test() {
    Task {
      do {
        _ = try await library.test(server.extension, server: server.server, client: client)
      } catch {
        presence.raise(
          error, title: l.shared("settings.extensions.connection.testFailedTitle"), client: client, l
        ) {
          failure = $0
        }
      }
    }
  }
}

private struct ConnectionLine: View {
  var connection: ControlOutput.ConnectionCheck
  @Environment(\.localizer) private var l

  var body: some View {
    let result = ConnectionWords.result(connection)
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        SoftBadge(l.shared(ConnectionWords.resultKey(result)), tint: ConnectionWords.tone(result).tint)
        if let tools = ConnectionWords.tools(connection) {
          SoftBadge(l.shared("settings.accounts.mcp.toolCount", tools), style: .bordered)
        }
      }
      .accessibilityElement(children: .combine)
      if let note = ConnectionWords.note(connection) {
        Text(verbatim: l.shared(note.key, arguments: note.arguments))
      }
      if let detail = ConnectionWords.detail(connection) {
        Text(verbatim: detail)
          .font(.caption.monospaced())
          .foregroundStyle(.secondary)
          .textSelection(.enabled)
      }
    }
  }
}

/// Which agents run their own MCP server of a library server's name in its place, ported from the desktop window's
/// `OverriddenNote.tsx`: a sentence saying that they use theirs instead of this one, then a line for each, the agent
/// by its label with the account or the project named where the device holds it.
struct OverriddenLines: View {
  let client: DeviceClient
  var overriddenBy: [ControlOutput.ServerOverriddenBy]
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: l.shared("settings.extensions.overridden.title", overriddenBy.count))
      ForEach(Array(overriddenBy.enumerated()), id: \.offset) { _, entry in
        Text(verbatim: line(entry))
          .padding(.leading, 12)
      }
    }
  }

  private func line(_ entry: ControlOutput.ServerOverriddenBy) -> String {
    let store = client.store
    let source = OverrideWords.source(
      entry,
      accountName: entry.account.flatMap { id in store.settings?.accounts.first { $0.id == id }?.name },
      projectName: entry.project.flatMap { store.projects[$0]?.name })
    let agent = l.providerLabel(entry.agent, store.providers)
    switch source {
    case .accountNamed(let name), .project(let name):
      return l.shared(OverrideWords.lineKey(source), agent, l.isolated(name))
    default:
      return l.shared(OverrideWords.lineKey(source), agent)
    }
  }
}
