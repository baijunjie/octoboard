import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Skills or Plugins tab: what is installed, grouped by where it came from with a count beside each heading, those
/// that match the search. With nothing installed it offers Import and Marketplace.
struct InstalledList: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var tab: ExtensionModel.InstalledTab
  var query: String
  var open: (ExtensionSheet) -> Void
  var showMarketplace: () -> Void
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
      let groups = ExtensionModel.installed(tab, packages: library.packages, query: query)
      if groups.isEmpty {
        if !query.trimmingCharacters(in: .whitespaces).isEmpty {
          NoMatch()
        } else {
          Section {
            ContentUnavailableView {
              Label(
                l.shared(tab == .plugins ? "settings.extensions.plugins.empty" : "settings.extensions.skills.empty"),
                systemImage: "shippingbox")
            } description: {
              Text(verbatim: l.shared("settings.extensions.packages.emptyDescription"))
            } actions: {
              Button(l.shared("settings.extensions.import.submit")) { open(.importPackage) }
              Button(l.shared("settings.extensions.tab.marketplace"), action: showMarketplace)
            }
          }
        }
      }
      ForEach(groups) { group in
        Section {
          ForEach(group.rows) { row in
            PackageRow(client: client, library: library, row: row, open: open)
          }
        } header: {
          HStack {
            Text(verbatim: l.shared(group.group.titleKey))
            Text(verbatim: l.number(group.rows.count)).foregroundStyle(.secondary)
          }
        }
      }
    }
  }
}

/// A standalone skill, a plugin, or a skill of a plugin. Pressing the row opens its files (a plugin's skill: that
/// skill's alone); at its end are its switch and, but for a plugin's skill, its menu. Under the name, where it came
/// from and its description; under those, for a package, what its automatic updates and rules say. A plugin lists the
/// MCP servers it declares with a switch each.
private struct PackageRow: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var row: ExtensionModel.InstalledRow
  var open: (ExtensionSheet) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let pkg = row.package
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 8) {
        Button {
          open(.files(pkg.id, skill: row.pluginSkill))
        } label: {
          summary.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(Text(verbatim: l.shared("settings.extensions.files.openLabel", l.isolated(row.name))))
        toggle
        if row.pluginSkill == nil {
          PackageMenu(client: client, library: library, pkg: pkg, open: open)
        }
      }
      if row.pluginSkill == nil, pkg.kind == .plugin, let servers = pkg.servers, !servers.isEmpty {
        PluginServers(client: client, pkg: pkg, servers: servers)
      }
    }
  }

  private var summary: some View {
    let pkg = row.package
    return VStack(alignment: .leading, spacing: 3) {
      WrappingBadges(name: row.name) {
        if row.pluginSkill == nil, let version = pkg.version {
          SoftBadge(version, style: .bordered).environment(\.layoutDirection, .leftToRight)
        }
        if row.pluginSkill == nil, pkg.kind == .plugin {
          SoftBadge(l.shared("settings.extensions.plugin.skills", pkg.skills.count), style: .bordered)
        }
        if row.pluginSkill != nil {
          SoftBadge(l.shared("settings.extensions.skill.pluginBadge", l.isolated(pkg.name)), style: .bordered)
        }
        if row.pluginSkill == nil, library.updating.contains(pkg.id) {
          SoftBadge(l.shared("settings.extensions.update.running"), spinner: true)
        }
        if ExtensionModel.showsDisabled(row) {
          SoftBadge(l.shared("settings.extensions.disabled.badge"))
        }
      }
      Text(
        verbatim: [ExtensionModel.origin(pkg, l.words), row.description ?? ""].filter { !$0.isEmpty }.joined(
          separator: " · ")
      )
      .font(.footnote).foregroundStyle(.secondary).lineLimit(2)
      if row.pluginSkill == nil {
        PackageDetails(client: client, pkg: pkg, rules: library.rules[pkg.id])
      }
    }
  }

  @ViewBuilder
  private var toggle: some View {
    let pkg = row.package
    if let skill = row.pluginSkill {
      Toggle(
        isOn: Binding(
          get: { ExtensionModel.skillEnabled(pkg, skill.name) },
          set: { enabled in
            client.perform(
              .setExtensionEnabled(.init(extension: pkg.id, skill: skill.name, enabled: enabled)),
              failureTitle: l.shared("settings.extensions.enabled.failedTitle.skill"))
          })
      ) {
        Text(verbatim: l.shared("settings.extensions.enabled.label", l.isolated(skill.name)))
      }
      .labelsHidden()
      .disabled(!pkg.enabled)
      .accessibilityHint(
        pkg.enabled ? Text("") : Text(verbatim: l.shared("settings.extensions.skill.pluginOff", l.isolated(pkg.name))))
    } else {
      PackageSwitch(client: client, pkg: pkg)
    }
  }
}

/// The menu of a standalone skill or a plugin: Rules, Update (unavailable while it runs), Versions and Delete, as the
/// package allows them.
private struct PackageMenu: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var pkg: ControlOutput.ExtensionPackage
  var open: (ExtensionSheet) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    Menu {
      ForEach(ExtensionModel.actions(pkg), id: \.self) { action in
        switch action {
        case .rules:
          Button {
            open(.rules(pkg.id))
          } label: {
            Label(l.shared("settings.extensions.rules.button"), systemImage: "pencil")
          }
        case .update:
          Button {
            Task { await ExtensionUpdate.run(pkg, library: library, client: client, l, toasts: toasts) }
          } label: {
            Label(l.shared("settings.extensions.update.button"), systemImage: "arrow.triangle.2.circlepath")
          }
          .disabled(library.updating.contains(pkg.id))
        case .versions:
          Button {
            open(.versions(pkg.id))
          } label: {
            Label(l.shared("settings.extensions.versions.open"), systemImage: "clock.arrow.circlepath")
          }
        case .delete:
          Divider()
          Button(role: .destructive) {
            open(.delete(pkg.id))
          } label: {
            Label(l.shared("common.delete"), systemImage: "trash")
          }
        }
      }
    } label: {
      Image(systemName: "ellipsis.circle")
        .imageScale(.large)
        .touchTarget()
    }
    .accessibilityLabel(Text(verbatim: l.shared("settings.extensions.actions", l.isolated(pkg.name))))
  }
}

/// The MCP servers a plugin declares, under the label, each by its name with a switch of its own that shows off and
/// cannot be changed while the plugin is off.
private struct PluginServers: View {
  let client: DeviceClient
  var pkg: ControlOutput.ExtensionPackage
  var servers: [String]
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: l.shared("settings.extensions.plugin.servers")).font(.footnote).foregroundStyle(.secondary)
      ForEach(servers, id: \.self) { server in
        Toggle(
          isOn: Binding(
            get: { ExtensionModel.serverEnabled(pkg, server) },
            set: { enabled in
              client.perform(
                .setExtensionEnabled(.init(extension: pkg.id, server: server, enabled: enabled)),
                failureTitle: l.shared("settings.extensions.enabled.failedTitle.pluginServer"))
            })
        ) {
          Text(verbatim: server).font(.callout).environment(\.layoutDirection, .leftToRight)
        }
        .disabled(!pkg.enabled)
        .accessibilityLabel(Text(verbatim: l.shared("settings.extensions.server.enabledLabel", l.isolated(server))))
        .accessibilityHint(
          pkg.enabled
            ? Text("") : Text(verbatim: l.shared("settings.extensions.server.pluginOff", l.isolated(pkg.name))))
      }
    }
    .accessibilityElement(children: .contain)
  }
}
