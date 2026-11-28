import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Connectors tab, ported from the desktop window's `InstalledConnectors.tsx`: the connectors under the Connectors
/// heading with their count, those that match the search by name, description or target. With no connector it offers
/// New connector and Import MCP JSON.
struct ConnectorList: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var query: String
  var open: (ExtensionSheet) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    if library.packagesStatus != .ready {
      Section {
        ReadStatus(
          loading: l.shared("settings.extensions.packages.loading"),
          failedTitle: l.shared("settings.extensions.packages.loadFailed"),
          failure: ReadStatus.failure(library.packagesStatus, error: library.packagesError),
          retrying: library.retryingPackages, announcesOnAppear: true
        ) {
          Task { await library.listPackages(client, retry: true) }
        }
      }
    } else {
      let connectors = ConnectorWords.connectors(library.packages, query: query)
      if connectors.isEmpty {
        if !query.trimmingCharacters(in: .whitespaces).isEmpty {
          NoMatch()
        } else {
          Section {
            ContentUnavailableView {
              Label(l.shared("settings.extensions.connectors.empty"), systemImage: "powerplug")
            } description: {
              Text(
                verbatim: l.shared(
                  "settings.extensions.connectors.emptyDescription",
                  l.isolated(l.shared("settings.accounts.mcp.title"))))
            } actions: {
              Button(l.shared("settings.extensions.connector.newTitle")) { open(.newConnector(.blank)) }
              Button(l.shared("settings.extensions.mcpJson.title")) { open(.importMcpJson) }
            }
          }
        }
      } else {
        Section {
          ForEach(connectors, id: \.id) { connector in
            ConnectorRow(client: client, library: library, connector: connector, open: open)
          }
        } header: {
          HStack {
            Text(verbatim: l.shared("settings.extensions.tab.connectors"))
            Text(verbatim: l.number(connectors.count)).foregroundStyle(.secondary)
          }
        }
      }
    }
  }
}

/// One connector: pressing it opens Edit (its rules, for a kind of server this build does not know). Its name with a
/// Local or Remote badge, its sign-in state where it signs in with OAuth, Disabled while it is off and a mark for a
/// secret that is not set; under them its target and description and its rules. At its end its switch and menu (Edit,
/// Rules, Delete); under it where its sign-in stands, then Cancel while a sign-in waits and Sign out while signed in,
/// held while a sign-in waits. Signing in is never offered: the sign-in page returns to the daemon's computer, where it
/// is done, as the row says.
private struct ConnectorRow: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var connector: ControlOutput.ExtensionPackage
  var open: (ExtensionSheet) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts
  @State private var signingOut = false
  @State private var cancelling = false

  private var known: Bool { connector.connector.map(ConnectorWords.isKnown) ?? false }
  private var oauth: Bool { ConnectorWords.signsInWithOAuth(connector) }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 8) {
        Button {
          open(known ? .editConnector(connector.id) : .rules(connector.id))
        } label: {
          summary.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(
          Text(
            verbatim: l.shared(
              known ? "settings.extensions.connector.editLabel" : "settings.extensions.rules.openLabel",
              l.isolated(connector.name))))
        PackageSwitch(client: client, pkg: connector)
        menu
      }
      // Beside the actions, not in the button that opens the editor, so VoiceOver reaches its Details and its text
      // can be selected.
      if oauth { signInLine }
      signInActions
    }
    // Said as the sign-in turns to waiting, not as the row appears: a row of the lazy list appears again each time it
    // is scrolled back into view.
    .onChange(of: ConnectorWords.signInWaits(connector)) { _, waits in
      if waits {
        AccessibilityNotification.Announcement(l.shared("settings.extensions.connector.signIn.waiting")).post()
      }
    }
  }

  private var summary: some View {
    let server = connector.connector
    let unset = known && server.map(ConnectorWords.hasUnsetSecret) == true
    let expired = oauth && ConnectorWords.signInState(connector) == .expired
    return VStack(alignment: .leading, spacing: 3) {
      WrappingBadges(name: connector.name) {
        if known, let local = server.flatMap(ConnectorWords.isLocal) {
          SoftBadge(
            l.shared(
              local ? "settings.extensions.connector.badge.local" : "settings.extensions.connector.badge.remote"),
            style: .bordered)
        }
        if oauth { signInBadge }
        if !connector.enabled { SoftBadge(l.shared("settings.extensions.disabled.badge")) }
        if unset {
          // The footnote under the name says a secret is not set, and the Expired badge that the sign-in expired.
          Image(systemName: expired ? "exclamationmark.circle.fill" : "exclamationmark.triangle.fill")
            .foregroundStyle(expired ? .red : .orange)
            .accessibilityHidden(true)
        }
      }
      if known, let server {
        Text(verbatim: ConnectorWords.target(server))
          .font(.footnote.monospaced())
          .foregroundStyle(.secondary)
          .lineLimit(1)
          .truncationMode(.middle)
          .environment(\.layoutDirection, .leftToRight)
      }
      if let description = connector.description, !description.isEmpty {
        Text(verbatim: description).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
      }
      if unset {
        Footnote(text: l.shared("settings.extensions.connector.secretNotSet"))
      }
      PackageDetails(client: client, pkg: connector, rules: library.rules[connector.id])
    }
  }

  private var signInBadge: some View {
    switch ConnectorWords.signInState(connector) {
    case .signedIn: SoftBadge(l.shared("settings.extensions.connector.signIn.signedIn"), tint: .green)
    case .expired: SoftBadge(l.shared("settings.extensions.connector.signIn.expired"), tint: .red)
    default: SoftBadge(l.shared("settings.extensions.connector.signIn.signedOut"), tint: .orange)
    }
  }

  /// Where the sign-in stands: waiting for the browser on the daemon's computer (announced as it turns to waiting), since
  /// when it is signed in, or, signed out or expired, what that means (why it expired in the server's or daemon's words,
  /// behind Details) and that signing in is done on the daemon's computer.
  @ViewBuilder
  private var signInLine: some View {
    let state = ConnectorWords.signInState(connector)
    if ConnectorWords.signInWaits(connector) {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Footnote(text: l.shared("settings.extensions.connector.signIn.waiting"))
      }
      .accessibilityElement(children: .combine)
    } else if state == .signedIn {
      TimelineView(.periodic(from: .now, by: 30)) { context in
        Footnote(text: signedIn(now: context.date))
      }
    } else {
      VStack(alignment: .leading, spacing: 2) {
        Footnote(
          text: l.shared(
            state == .expired
              ? "settings.extensions.connector.signIn.expiredNoWhy"
              : "settings.extensions.connector.signIn.signedOutNote"))
        if state == .expired, let error = connector.connectorSignIn?.error, !error.isEmpty {
          DetailsDisclosure(text: error)
        }
        Footnote(text: l.app("settings.extensions.connector.signIn.onDaemonComputer"))
      }
    }
  }

  private func signedIn(now: Date) -> String {
    guard let at = connector.connectorSignIn?.signedInAt else {
      return l.shared("settings.extensions.connector.signIn.signedIn")
    }
    if abs(now.timeIntervalSince(Date(epochMilliseconds: at))) < 60 {
      return l.shared("settings.extensions.connector.signIn.signedInNow")
    }
    return l.shared("settings.extensions.connector.signIn.signedInAge", RelativeTime.text(at, now: now, l))
  }

  @ViewBuilder
  private var signInActions: some View {
    let actions = ConnectorWords.signInActions(connector)
    if actions.cancel || actions.signOut {
      HStack {
        if actions.cancel {
          Button(action: cancel) {
            Text(verbatim: l.shared("common.cancel")).pendingLabel(cancelling).touchTarget()
          }
          .disabled(cancelling)
          .accessibilityLabel(
            Text(
              verbatim: l.shared("settings.extensions.connector.signIn.cancelLabel", l.isolated(connector.name))))
        }
        if actions.signOut {
          // Held while a sign-in waits, as the desktop window holds it.
          Button(action: signOut) {
            Text(verbatim: l.shared("settings.extensions.connector.signIn.signOut"))
              .pendingLabel(signingOut || actions.signOutHeld)
              .touchTarget()
          }
          .disabled(signingOut || actions.signOutHeld)
          .accessibilityLabel(
            Text(
              verbatim: l.shared("settings.extensions.connector.signIn.signOutLabel", l.isolated(connector.name))))
        }
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
    }
  }

  private var menu: some View {
    Menu {
      if known {
        Button {
          open(.editConnector(connector.id))
        } label: {
          Label(l.shared("settings.extensions.connector.edit"), systemImage: "square.and.pencil")
        }
      }
      Button {
        open(.rules(connector.id))
      } label: {
        Label(l.shared("settings.extensions.rules.button"), systemImage: "pencil")
      }
      Divider()
      Button(role: .destructive) {
        open(.delete(connector.id))
      } label: {
        Label(l.shared("common.delete"), systemImage: "trash")
      }
    } label: {
      Image(systemName: "ellipsis.circle")
        .imageScale(.large)
        .touchTarget()
    }
    .accessibilityLabel(Text(verbatim: l.shared("settings.extensions.actions", l.isolated(connector.name))))
  }

  /// Sign out: a notice once done, a refusal an error alert.
  private func signOut() {
    guard !signingOut else { return }
    signingOut = true
    Task {
      do {
        _ = try await client.request(.signOutConnector(.init(extension: connector.id)))
        toasts?.show(
          kind: "extensions",
          l.shared("settings.extensions.connector.signIn.signedOutNotice", l.isolated(connector.name)))
      } catch {
        client.report(
          error as? RequestError ?? .connectionLost,
          title: l.shared("settings.extensions.connector.signIn.signOutFailedTitle"))
      }
      signingOut = false
    }
  }

  /// Cancel of a sign-in a desktop window started: a refusal is an error alert, but for one that comes after the
  /// sign-in ended, which its own end answers.
  private func cancel() {
    guard !cancelling else { return }
    cancelling = true
    Task {
      do {
        _ = try await client.request(.cancelConnectorSignIn(.init(extension: connector.id)))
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
