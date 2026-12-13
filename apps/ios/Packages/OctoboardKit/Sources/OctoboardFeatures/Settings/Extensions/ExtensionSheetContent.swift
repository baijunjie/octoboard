import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The sheet the Skills, plugins and connectors section has open, about the package, plugin server or marketplace it
/// names by id, which it follows as the library changes: it closes once its subject is gone from a listing that is held.
/// The details of a server open its editor in their place (`open`).
struct ExtensionSheetContent: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var sheet: ExtensionSheet
  var onAdded: (String, ControlOutput.ExtensionPackage) -> Void
  /// The packages one Import brought in: one, named in a notice, or several skills, counted in one.
  var onImported: ([ControlOutput.ExtensionPackage]) -> Void
  var onMarketplaceAdded: () -> Void
  var onConnectorsCreated: (Int) -> Void
  var open: (ExtensionSheet) -> Void
  var onClose: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    content
      .onChange(of: subjectGone, initial: true) { _, gone in
        if gone { onClose() }
      }
  }

  private func package(_ id: String) -> ControlOutput.ExtensionPackage? {
    library.packages.first { $0.id == id }
  }

  private func marketplace(_ id: String) -> ControlOutput.ExtensionMarketplace? {
    library.marketplaces.first { $0.id == id }
  }

  /// Whether the package or marketplace the sheet is about is no longer in a listing that is held.
  private var subjectGone: Bool {
    switch sheet {
    case .files(let id, _), .rules(let id), .versions(let id), .delete(let id), .editConnector(let id):
      library.packagesStatus == .ready && package(id) == nil
    case .marketplacePlugins(let id), .removeMarketplace(let id):
      library.marketplacesStatus == .ready && marketplace(id) == nil
    case .serverDetails(let id, let server?), .configurePluginServer(let id, let server):
      library.packagesStatus == .ready && PluginServerWords.server(library.packages, plugin: id, name: server) == nil
    case .serverDetails(let id, nil):
      library.packagesStatus == .ready && package(id) == nil
    case .importPackage, .addMarketplace, .support, .newConnector, .importMcpJson:
      false
    }
  }

  @ViewBuilder
  private var content: some View {
    switch sheet {
    case .importPackage:
      ImportExtensionSheet(
        client: client, onImported: onImported, onAddMarketplace: { open(.addMarketplace(source: $0)) },
        onClose: onClose)
    case .addMarketplace(let source):
      AddMarketplaceSheet(client: client, source: source, onAdded: onMarketplaceAdded, onClose: onClose)
    case .support:
      AgentSupportSheet(client: client, onClose: onClose)
    case .files(let id, let skill):
      if let pkg = package(id) { ExtensionFilesSheet(client: client, pkg: pkg, skill: skill, onClose: onClose) }
    case .rules(let id):
      if let pkg = package(id) { ExtensionRulesSheet(client: client, pkg: pkg, onClose: onClose) }
    case .versions(let id):
      if let pkg = package(id) {
        ExtensionVersionsSheet(client: client, library: library, pkg: pkg, onClose: onClose)
      }
    case .delete(let id):
      if let pkg = package(id) { deleteConfirmation(pkg) }
    case .marketplacePlugins(let id):
      if let marketplace = marketplace(id) {
        MarketplacePluginsSheet(
          client: client, library: library, marketplace: marketplace, onInstalled: { onAdded("installed", $0) },
          onClose: onClose)
      }
    case .removeMarketplace(let id):
      if let marketplace = marketplace(id) { removeConfirmation(marketplace) }
    case .newConnector(let start):
      ConnectorEditorSheet(
        client: client, editing: nil, start: start,
        onSaved: { created in
          if let created { onAdded("created", created) } else { onClose() }
        }, onClose: onClose)
    case .editConnector(let id):
      if let pkg = package(id) {
        ConnectorEditorSheet(client: client, editing: pkg, onSaved: { _ in onClose() }, onClose: onClose)
      }
    case .importMcpJson:
      ImportMcpJsonSheet(client: client, onCreated: onConnectorsCreated, onClose: onClose)
    case .serverDetails(let id, let name?):
      if let found = PluginServerWords.server(library.packages, plugin: id, name: name) {
        ServerDetailsSheet(
          client: client, library: library, server: LibraryServer(plugin: found.plugin, server: found.server),
          onConfigure: { open(.configurePluginServer(id, server: name)) }, onClose: onClose)
      }
    case .serverDetails(let id, nil):
      if let pkg = package(id) {
        ServerDetailsSheet(
          client: client, library: library, server: LibraryServer(connector: pkg),
          onConfigure: { open(.editConnector(id)) }, onClose: onClose)
      }
    case .configurePluginServer(let id, let name):
      if let found = PluginServerWords.server(library.packages, plugin: id, name: name) {
        PluginServerEditorSheet(client: client, plugin: found.plugin, server: found.server, onClose: onClose)
      }
    }
  }

  private var presented: Binding<Bool> {
    Binding(get: { true }, set: { if !$0 { onClose() } })
  }

  /// Delete asks first, titled as the package's kind: it names the package and says that sessions launched from now on
  /// are no longer given it.
  private func deleteConfirmation(_ pkg: ControlOutput.ExtensionPackage) -> some View {
    let kind = ExtensionModel.wordedKind(pkg.kind)
    return ExtensionConfirmation(
      title: l.shared("settings.extensions.delete.title.\(kind)"),
      subject: l.shared(
        pkg.kind == .connector ? "settings.extensions.delete.subject.connector" : "settings.extensions.delete.subject",
        l.isolated(pkg.name)),
      message: l.shared("settings.extensions.delete.message"), confirmLabel: l.shared("common.delete"),
      failedTitle: l.shared("settings.extensions.delete.failedTitle.\(kind)"), isPresented: presented
    ) {
      try await client.request(.deleteExtension(.init(extension: pkg.id)))
    }
  }

  /// Remove of a marketplace asks first: it names the marketplace and says its plugins stay but can no longer be
  /// updated.
  private func removeConfirmation(_ marketplace: ControlOutput.ExtensionMarketplace) -> some View {
    ExtensionConfirmation(
      title: l.shared("settings.extensions.marketplace.remove.title"),
      subject: l.shared("settings.extensions.marketplace.remove.subject", l.isolated(marketplace.name)),
      message: l.shared("settings.extensions.marketplace.remove.message"), confirmLabel: l.shared("common.remove"),
      failedTitle: l.shared("settings.extensions.marketplace.remove.failedTitle"), isPresented: presented
    ) {
      try await client.request(.removeExtensionMarketplace(.init(marketplace: marketplace.id)))
    }
  }
}

/// A destructive confirmation whose failure is an alert over it.
private struct ExtensionConfirmation: View {
  var title: String
  var subject: String
  var message: String
  var confirmLabel: String
  var failedTitle: String
  var isPresented: Binding<Bool>
  var confirm: () async throws -> ControlOutput.Event
  @Environment(\.localizer) private var l
  @State private var failure: DialogFailure?

  var body: some View {
    ConfirmSheet(
      title: title, subject: subject, message: message, confirmLabel: confirmLabel, destructive: true,
      failure: $failure, isPresented: isPresented
    ) {
      EmptyView()
    } onConfirm: {
      do {
        _ = try await confirm()
        return true
      } catch {
        failure = l.failure(error, title: failedTitle)
        return false
      }
    }
  }
}

/// A sheet's own navigation with its title and a Done button.
struct SheetFrame<Content: View>: View {
  var title: String
  var onClose: () -> Void
  @ViewBuilder var content: Content
  @Environment(\.localizer) private var l

  var body: some View {
    NavigationStack {
      content
        .navigationTitle(Text(verbatim: title))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .confirmationAction) {
            Button(action: onClose) { Text(verbatim: l.shared("common.close")) }
          }
        }
    }
  }
}
