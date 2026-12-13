import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Connectors tab, ported from the desktop window's `InstalledConnectors.tsx`: the MCP servers the library gives to
/// sessions, in two groups under a heading with its count (an empty group is left out): the connectors, those that
/// match the search by name, description or target, and From plugins, the MCP servers the installed plugins declare,
/// by name, target or plugin name. With neither it offers New connector and Import MCP JSON.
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
      let pluginServers = PluginServerWords.rows(library.packages, query: query)
      if connectors.isEmpty && pluginServers.isEmpty {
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
      }
      if !connectors.isEmpty {
        Section {
          ForEach(connectors, id: \.id) { connector in
            ConnectorRow(client: client, library: library, connector: connector, open: open)
          }
        } header: {
          GroupHeader(title: l.shared("settings.extensions.tab.connectors"), count: connectors.count)
        }
      }
      if !pluginServers.isEmpty {
        Section {
          ForEach(pluginServers) { row in
            PluginServerRow(client: client, plugin: row.plugin, server: row.server, open: open)
          }
        } header: {
          GroupHeader(title: l.shared("settings.extensions.group.fromPlugins"), count: pluginServers.count)
        }
      }
    }
  }
}

/// One connector: pressing it opens Edit (its rules, for a kind of server this build does not know). Its name with a
/// Local or Remote badge; under them its target and description and its rules. At its end its switch and menu (Edit,
/// Rules, Delete); under it its one status badge, which opens its details, and Cancel while a sign-in waits and Sign out
/// while signed in, held while a sign-in waits. Signing in is never offered: the sign-in page returns to the daemon's
/// computer, where it is done, as the details say.
private struct ConnectorRow: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var connector: ControlOutput.ExtensionPackage
  var open: (ExtensionSheet) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let server = LibraryServer(connector: connector)
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 8) {
        Button {
          open(server.known ? .editConnector(connector.id) : .rules(connector.id))
        } label: {
          summary(server).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(
          Text(
            verbatim: l.shared(
              server.known ? "settings.extensions.connector.editLabel" : "settings.extensions.rules.openLabel",
              l.isolated(connector.name))))
        PackageSwitch(client: client, pkg: connector)
        menu(server)
      }
      StatusLine(client: client, server: server) { open(.serverDetails(connector.id, server: nil)) }
    }
    .signInAnnounced(server.signingIn)
  }

  private func summary(_ server: LibraryServer) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      WrappingBadges(name: connector.name) {
        if server.known, let local = connector.connector.flatMap(ConnectorWords.isLocal) {
          KindBadge(local: local)
        }
      }
      if server.known, let target = connector.connector.map(ConnectorWords.target) {
        TargetLine(target: target)
      }
      if let description = connector.description, !description.isEmpty {
        Text(verbatim: description).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
      }
      PackageDetails(client: client, pkg: connector, rules: library.rules[connector.id])
    }
  }

  private func menu(_ server: LibraryServer) -> some View {
    Menu {
      if server.known {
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
}

/// One MCP server of an installed plugin, ported from the desktop window's `PluginServerRow.tsx`: its name with a badge
/// naming its plugin and a Local or Remote badge, its target under them, and under that its one status badge, which
/// opens its details, with Cancel and Sign out of its own sign-in as a connector has them. It has no description and no
/// rules line, those being its plugin's. Its switch turns that server alone on or off, and shows off and cannot be
/// changed while the plugin is off; its menu holds Configure and the plugin's rules. Pressing the row opens Configure; a
/// server whose definition this build cannot show has no kind, no target and no Configure, and pressing its row opens
/// its plugin's rules.
private struct PluginServerRow: View {
  let client: DeviceClient
  var plugin: ControlOutput.ExtensionPackage
  var server: ControlOutput.PluginServer
  var open: (ExtensionSheet) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let facts = LibraryServer(plugin: plugin, server: server)
    let definition = PluginServerWords.knownDefinition(server)
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 8) {
        Button {
          open(facts.known ? .configurePluginServer(plugin.id, server: server.name) : .rules(plugin.id))
        } label: {
          VStack(alignment: .leading, spacing: 3) {
            WrappingBadges(name: server.name) {
              SoftBadge(l.shared("settings.extensions.skill.pluginBadge", l.isolated(plugin.name)), style: .bordered)
              if let definition, let local = ConnectorWords.isLocal(definition) {
                KindBadge(local: local)
              }
            }
            if let definition {
              TargetLine(target: ConnectorWords.target(definition))
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(
          Text(
            verbatim: facts.known
              ? l.shared("settings.extensions.pluginServer.configureLabel", l.isolated(server.name))
              : l.shared("settings.extensions.rules.openLabel", l.isolated(plugin.name))))
        toggle
        menu(known: facts.known)
      }
      StatusLine(client: client, server: facts) { open(.serverDetails(plugin.id, server: server.name)) }
    }
    .signInAnnounced(facts.signingIn)
  }

  private var toggle: some View {
    Toggle(
      isOn: Binding(
        get: { ExtensionModel.serverEnabled(plugin, server.name) },
        set: { enabled in
          client.perform(
            .setExtensionEnabled(.init(extension: plugin.id, server: server.name, enabled: enabled)),
            failureTitle: l.shared("settings.extensions.enabled.failedTitle.pluginServer"))
        })
    ) {
      Text(verbatim: l.shared("settings.extensions.server.enabledLabel", l.isolated(server.name)))
    }
    .labelsHidden()
    .disabled(!plugin.enabled)
    .accessibilityHint(
      plugin.enabled
        ? Text("") : Text(verbatim: l.shared("settings.extensions.server.pluginOff", l.isolated(plugin.name))))
  }

  private func menu(known: Bool) -> some View {
    Menu {
      if known {
        Button {
          open(.configurePluginServer(plugin.id, server: server.name))
        } label: {
          Label(l.shared("settings.extensions.pluginServer.configure"), systemImage: "square.and.pencil")
        }
      }
      Button {
        open(.rules(plugin.id))
      } label: {
        Label(l.shared("settings.extensions.pluginServer.rules"), systemImage: "pencil")
      }
    } label: {
      Image(systemName: "ellipsis.circle")
        .imageScale(.large)
        .touchTarget()
    }
    .accessibilityLabel(Text(verbatim: l.shared("settings.extensions.actions", l.isolated(server.name))))
  }
}

/// A server's status badge, which opens its details, with Cancel and Sign out at the line's end: beside the button that
/// opens the editor rather than in it, so each is a control of its own. Laid by the space there is: the tool count goes
/// under the status, and Cancel and Sign out, as a group, under both, where a line cannot hold them (a long status
/// word, an accessibility text size); where even the pair does not fit on a line, they wrap within the group. The same
/// views in every arrangement, so a Cancel or Sign out under way stays held. A little room under the line keeps the
/// badge's whole 44 pt touch target inside the row, which ends hit testing at its edge.
private struct StatusLine: View {
  let client: DeviceClient
  var server: LibraryServer
  var openDetails: () -> Void

  var body: some View {
    FlowLayout(spacing: 6, trailingLast: true) {
      ServerStatusBadge(server: server, open: openDetails)
      ServerSignInActions(client: client, server: server)
    }
    .padding(.bottom, 4)
  }
}

/// A server's Local or Remote badge.
private struct KindBadge: View {
  var local: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    SoftBadge(
      l.shared(local ? "settings.extensions.connector.badge.local" : "settings.extensions.connector.badge.remote"),
      style: .bordered)
  }
}

/// What a server reaches, in one line read left to right: its command line, or its URL.
private struct TargetLine: View {
  var target: String

  var body: some View {
    Text(verbatim: target)
      .font(.footnote.monospaced())
      .foregroundStyle(.secondary)
      .lineLimit(1)
      .truncationMode(.middle)
      .environment(\.layoutDirection, .leftToRight)
  }
}

extension View {
  /// Says that a sign-in waits as it turns to waiting, not as the row appears: a row of the lazy list appears again
  /// each time it is scrolled back into view.
  fileprivate func signInAnnounced(_ waits: Bool) -> some View {
    modifier(SignInAnnouncement(waits: waits))
  }
}

private struct SignInAnnouncement: ViewModifier {
  var waits: Bool
  @Environment(\.localizer) private var l

  func body(content: Content) -> some View {
    content.onChange(of: waits) { _, waits in
      if waits {
        AccessibilityNotification.Announcement(l.shared("settings.extensions.connector.signIn.waiting")).post()
      }
    }
  }
}
