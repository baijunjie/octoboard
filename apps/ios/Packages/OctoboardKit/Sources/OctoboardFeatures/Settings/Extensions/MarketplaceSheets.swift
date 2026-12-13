import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Imports a skill or plugin from the source typed, sent as it is (`import_extension`): a folder picked through the
/// daemon's directory listing, or a path or repository typed. A refusal is an alert over the sheet, which keeps the
/// source.
struct ImportExtensionSheet: View {
  let client: DeviceClient
  var onImported: (ControlOutput.ExtensionPackage) -> Void
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var path = ""
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?

  private var missing: Bool { path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          PathField(
            label: l.shared("settings.extensions.import.pathLabel"), text: $path,
            prompt: l.shared("settings.extensions.import.pathPlaceholder"), isReadOnly: busy)
          NavigationLink {
            DirectoryBrowser(client: client, start: missing ? "~" : path) { path = $0 }
          } label: {
            Text(verbatim: l.shared("common.browse"))
          }
          .disabled(busy)
        } header: {
          Text(verbatim: l.shared("settings.extensions.import.pathLabel"))
        } footer: {
          VStack(alignment: .leading, spacing: 4) {
            if attempted, missing { FormError(text: l.shared("settings.extensions.import.pathRequired")) }
            Text(
              verbatim: l.shared(
                "settings.extensions.import.pathDescription", l.isolated("owner/repo"), l.isolated("SKILL.md"),
                l.isolated("plugin.json")))
          }
        }
      }
      .navigationTitle(Text(verbatim: l.shared("settings.extensions.import.title")))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel"), action: onClose).disabled(busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: submit) {
            Text(verbatim: l.shared("settings.extensions.import.submit")).pendingLabel(busy)
          }
          .disabled(busy)
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .dialogFailure($failure)
  }

  private func submit() {
    attempted = true
    guard !missing, !busy else { return }
    busy = true
    Task {
      do {
        if case .extensionImported(let reply) = try await client.request(.importExtension(.init(path: path))) {
          onImported(reply.extension)
        }
      } catch {
        failure = l.failure(error, title: l.shared("settings.extensions.import.failedTitle"))
      }
      busy = false
    }
  }
}

/// Adds a plugin marketplace: a folder on the daemon's host (Browse picks one), a git URL or a GitHub `owner/repo`,
/// in the format of an agent that defines one, found from what it holds unless one is chosen. A refusal is an alert over
/// the sheet, which keeps what was typed.
struct AddMarketplaceSheet: View {
  let client: DeviceClient
  var onAdded: () -> Void
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var source = ""
  /// The chosen format: an agent's id, or nil to detect it.
  @State private var format: String?
  @State private var attempted = false
  @State private var busy = false
  @State private var failure: DialogFailure?

  private var missing: Bool { source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          PathField(
            label: l.shared("settings.extensions.marketplace.add.sourceLabel"), text: $source,
            prompt: l.shared("settings.extensions.marketplace.add.sourcePlaceholder"), isReadOnly: busy)
          NavigationLink {
            DirectoryBrowser(client: client, start: missing ? "~" : source) { source = $0 }
          } label: {
            Text(verbatim: l.shared("common.browse"))
          }
          .disabled(busy)
        } header: {
          Text(verbatim: l.shared("settings.extensions.marketplace.add.sourceLabel"))
        } footer: {
          VStack(alignment: .leading, spacing: 4) {
            if attempted, missing { FormError(text: l.shared("settings.extensions.marketplace.add.sourceRequired")) }
            Text(verbatim: l.shared("settings.extensions.marketplace.add.sourceDescription", l.isolated("owner/repo")))
          }
        }
        Section {
          Picker(selection: $format) {
            Text(verbatim: l.shared("settings.extensions.marketplace.format.detect")).tag(String?.none)
            ForEach(ExtensionModel.marketplaceFormats(client.store.providers), id: \.self) { agent in
              Text(verbatim: l.providerLabel(agent, client.store.providers)).tag(String?.some(agent))
            }
          } label: {
            Text(verbatim: l.shared("settings.extensions.marketplace.add.formatLabel"))
          }
          .disabled(busy)
        }
      }
      .navigationTitle(Text(verbatim: l.shared("settings.extensions.marketplace.add.title")))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.cancel"), action: onClose).disabled(busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: submit) {
            Text(verbatim: l.shared("settings.extensions.marketplace.add.submit")).pendingLabel(busy)
          }
          .disabled(busy)
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .dialogFailure($failure)
  }

  private func submit() {
    attempted = true
    guard !missing, !busy else { return }
    busy = true
    Task {
      do {
        _ = try await client.request(.addExtensionMarketplace(.init(source: source, format: format)))
        onAdded()
      } catch {
        failure = l.failure(error, title: l.shared("settings.extensions.marketplace.add.failedTitle"))
      }
      busy = false
    }
  }
}

// MARK: - The plugins of a marketplace

/// Every plugin a marketplace offers, installed or not: an installed one marked Installed, any other with Install
/// (unavailable, saying why, for a source the app cannot install from). One install at a time, the sheet held open
/// meanwhile; a refusal is an alert. The catalogue is the one the marketplace's row shows, so Try again here updates both.
struct MarketplacePluginsSheet: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var marketplace: ControlOutput.ExtensionMarketplace
  var onInstalled: (ControlOutput.ExtensionPackage) -> Void
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var installing: String?
  @State private var failure: DialogFailure?

  var body: some View {
    let catalogue = library.catalogue(marketplace)
    NavigationStack {
      List {
        Section {
          Text(verbatim: l.shared("settings.extensions.marketplace.plugins.intro", l.isolated(marketplace.name)))
        }
        switch catalogue.status {
        case .loading, .failed:
          Section {
            ReadStatus(
              loading: l.shared("settings.extensions.marketplace.plugins.loading"),
              failedTitle: l.shared("settings.extensions.marketplace.plugins.loadFailed"),
              failure: ReadStatus.failure(catalogue.status, catalogue.failure),
              retrying: catalogue.retrying
            ) {
              library.retryCatalogue(marketplace, client: client)
            }
          }
        case .ready:
          let plugins = catalogue.plugins ?? []
          if plugins.isEmpty {
            ContentUnavailableView(
              l.shared("settings.extensions.marketplace.plugins.none"), systemImage: "shippingbox")
          } else {
            Section {
              ForEach(plugins, id: \.name) { plugin in row(plugin) }
            } header: {
              Text(verbatim: l.shared("settings.extensions.marketplace.plugins.list"))
            }
          }
        }
      }
      .navigationTitle(Text(verbatim: l.shared("settings.extensions.marketplace.plugins.title")))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(action: onClose) { Text(verbatim: l.shared("common.close")) }.disabled(installing != nil)
        }
      }
    }
    .interactiveDismissDisabled(installing != nil)
    .dialogFailure($failure)
  }

  private func row(_ plugin: ControlOutput.MarketplacePlugin) -> some View {
    HStack(alignment: .top, spacing: 8) {
      VStack(alignment: .leading, spacing: 3) {
        WrappingBadges(name: plugin.name) {
          if let version = plugin.version {
            SoftBadge(version, style: .bordered).environment(\.layoutDirection, .leftToRight)
          }
        }
        if let description = plugin.description {
          Text(verbatim: description).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
        }
        if !plugin.installable,
          !ExtensionModel.pluginInstalled(library.packages, marketplace: marketplace, plugin: plugin)
        {
          Footnote(text: l.shared("settings.extensions.marketplace.plugins.notInstallable"))
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if ExtensionModel.pluginInstalled(library.packages, marketplace: marketplace, plugin: plugin) {
        SoftBadge(l.shared("settings.extensions.marketplace.plugins.installed"), tint: .accentColor)
      } else {
        Button {
          install(plugin.name)
        } label: {
          Text(verbatim: l.shared("settings.extensions.marketplace.plugins.install"))
            .pendingLabel(installing == plugin.name)
            .touchTarget()
        }
        .buttonStyle(.bordered)
        .disabled(!plugin.installable || installing != nil)
        .accessibilityLabel(
          Text(verbatim: l.shared("settings.extensions.marketplace.plugins.installLabel", l.isolated(plugin.name))))
      }
    }
  }

  private func install(_ name: String) {
    guard installing == nil else { return }
    installing = name
    Task {
      do {
        if case .extensionInstalled(let reply) = try await client.request(
          .installMarketplacePlugin(.init(marketplace: marketplace.id, plugin: name)))
        {
          installing = nil
          onInstalled(reply.extension)
          return
        }
      } catch {
        failure = l.failure(error, title: l.shared("settings.extensions.marketplace.install.failedTitle"))
      }
      installing = nil
    }
  }
}
