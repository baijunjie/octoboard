import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Marketplace tab: the added marketplaces under their heading and count, those that match the search by name or
/// source. With none added it offers Add marketplace.
struct MarketplaceList: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var query: String
  var refreshing: Set<String>
  var refreshingAll: Bool
  var open: (ExtensionSheet) -> Void
  var onRefresh: (ControlOutput.ExtensionMarketplace) async -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    if library.marketplacesStatus != .ready {
      Section {
        ReadStatus(
          loading: l.shared("settings.extensions.marketplace.loading"),
          failedTitle: l.shared("settings.extensions.marketplace.loadFailed"),
          failure: ReadStatus.failure(library.marketplacesStatus, error: library.marketplacesError),
          retrying: library.retryingMarketplaces, announcesOnAppear: true
        ) {
          Task { await library.listMarketplaces(client, retry: true) }
        }
      }
    } else if library.marketplaces.isEmpty {
      Section {
        ContentUnavailableView {
          Label(l.shared("settings.extensions.marketplace.empty"), systemImage: "storefront")
        } description: {
          Text(verbatim: l.shared("settings.extensions.marketplace.emptyDescription"))
        } actions: {
          Button(l.shared("settings.extensions.marketplace.add.title")) { open(.addMarketplace(source: "")) }
        }
      }
    } else {
      let listed = library.marketplaces.filter { ExtensionModel.textMatches(query, $0.name, $0.source) }
      if listed.isEmpty {
        NoMatch()
      } else {
        Section {
          ForEach(listed, id: \.id) { marketplace in
            MarketplaceRow(
              client: client, library: library, marketplace: marketplace,
              refreshing: refreshing.contains(marketplace.id) || refreshingAll, open: open, onRefresh: onRefresh)
          }
        } header: {
          HStack {
            Text(verbatim: l.shared("settings.extensions.group.addedMarketplaces"))
            Text(verbatim: l.number(listed.count)).foregroundStyle(.secondary)
          }
        }
      }
    }
  }
}

/// One marketplace: its name with its format, its source and a status from its catalogue (the failure in red), then
/// Refresh and a menu with Remove. Pressing the row opens its plugins.
private struct MarketplaceRow: View {
  let client: DeviceClient
  let library: ExtensionLibrary
  var marketplace: ControlOutput.ExtensionMarketplace
  var refreshing: Bool
  var open: (ExtensionSheet) -> Void
  var onRefresh: (ControlOutput.ExtensionMarketplace) async -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let summary = ExtensionModel.catalogueSummary(
      library.catalogue(marketplace), packages: library.packages, marketplace: marketplace)
    HStack(alignment: .top, spacing: 8) {
      Button {
        open(.marketplacePlugins(marketplace.id))
      } label: {
        VStack(alignment: .leading, spacing: 3) {
          WrappingBadges(name: marketplace.name) {
            SoftBadge(l.providerLabel(marketplace.format, client.store.providers), style: .bordered)
          }
          Text(verbatim: marketplace.source)
            .font(.footnote.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
            .environment(\.layoutDirection, .leftToRight)
          if let summary {
            Text(verbatim: status(summary)).font(.footnote).foregroundStyle(summary == .failed ? .red : .secondary)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityHint(
        Text(verbatim: l.shared("settings.extensions.marketplace.plugins.open", l.isolated(marketplace.name))))
      Button {
        Task { await onRefresh(marketplace) }
      } label: {
        Image(systemName: "arrow.clockwise").pendingLabel(refreshing).touchTarget()
      }
      .buttonStyle(.borderless)
      .disabled(refreshing)
      .accessibilityLabel(
        Text(verbatim: l.shared("settings.extensions.marketplace.refreshLabel", l.isolated(marketplace.name))))
      Menu {
        Button(role: .destructive) {
          open(.removeMarketplace(marketplace.id))
        } label: {
          Label(l.shared("common.remove"), systemImage: "trash")
        }
      } label: {
        Image(systemName: "ellipsis.circle").imageScale(.large).touchTarget()
      }
      .accessibilityLabel(
        Text(verbatim: l.shared("settings.extensions.marketplace.actions", l.isolated(marketplace.name))))
    }
  }

  private func status(_ summary: ExtensionModel.CatalogueSummary) -> String {
    switch summary {
    case .failed: l.shared("settings.extensions.marketplace.plugins.loadFailed")
    case .offersNone: l.shared("settings.extensions.marketplace.plugins.none")
    case .allInstalled: l.shared("settings.extensions.marketplace.plugins.allInstalled")
    case .notInstalled(let count): l.shared("settings.extensions.marketplace.plugins.notInstalled", count)
    }
  }
}
