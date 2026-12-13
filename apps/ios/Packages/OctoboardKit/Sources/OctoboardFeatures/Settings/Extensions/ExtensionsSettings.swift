import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Settings' Skills, plugins and connectors section (`docs/product/skills-and-plugins-settings.md`), ported from the
/// desktop window's `settings/extensions/ExtensionsSection.tsx` as a remote window has it: the lead, the tabs (Skills,
/// Plugins, Connectors, Marketplace) with a search over the tab shown, and in the toolbar Update all on the Skills and
/// Plugins tabs or Refresh all marketplaces on the Marketplace tab, and a More menu (import a folder or zip archive, add
/// a marketplace, a new connector, import MCP JSON; Support by agent). Every dialog is a sheet over Settings, about one
/// package or marketplace by id, so it follows the library and closes when its subject goes.
///
/// The section is a form of its own rather than rows of the section screen's: the library is followed, and the toolbar
/// and the sheets are held, by the form, which stays laid out while the screen is shown. On a row of the lazy form they
/// would be dropped as the row is scrolled away, the following cancelled and its broadcasts missed
/// (`docs/structure/ios.md`, "Skills, plugins and connectors").
struct ExtensionsSettings: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var library = ExtensionLibrary()
  @State private var tab = ExtensionsTab.skills
  @State private var query = ""
  @State private var sheet: ExtensionSheet?
  /// The marketplaces whose catalogue is being read again from their row.
  @State private var refreshing: Set<String> = []
  @State private var refreshingAll = false

  var body: some View {
    Form {
      Section {
        tabPicker
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets())
      } header: {
        Text(verbatim: l.shared("settings.extensions.lead")).textCase(nil)
      }
      .id("extensions.library")
      Section {
        HStack {
          Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
          TextField(l.shared(tab.searchKey), text: $query, prompt: Text(verbatim: l.shared("common.search")))
            .fieldName(l.shared(tab.searchKey))
            .plainTextInput()
            .submitLabel(.search)
        }
      }
      switch tab {
      case .skills, .plugins:
        InstalledList(
          client: client, library: library, tab: tab == .skills ? .skills : .plugins, query: query,
          open: { sheet = $0 }, showMarketplace: { tab = .marketplace }
        )
        // A tab of its own, so switching Skills and Plugins lays its rows out afresh and says a search that matches
        // nothing there.
        .id(tab)
      case .connectors:
        ConnectorList(client: client, library: library, query: query, open: { sheet = $0 })
      case .marketplace:
        MarketplaceList(
          client: client, library: library, query: query, refreshing: refreshing, refreshingAll: refreshingAll,
          open: { sheet = $0 }, onRefresh: refresh)
      }
    }
    .task { await library.follow(client) }
    .toolbar { toolbar }
    .sheet(item: $sheet) { sheet in
      ExtensionSheetContent(
        client: client, library: library, sheet: sheet, onAdded: added,
        onMarketplaceAdded: {
          tab = .marketplace
          self.sheet = nil
        },
        onConnectorsCreated: { count in
          tab = .connectors
          self.sheet = nil
          toasts?.show(kind: "extensions", l.shared("settings.extensions.mcpJson.created", count))
        }, onClose: { self.sheet = nil })
    }
  }

  /// The tabs as the system's segmented control, as the iOS app switches the views of a page
  /// (`docs/conventions/ui-standard.md`, "Settings pages"), or as a menu of them at an accessibility text size, where
  /// the segments would cut their names short.
  @ViewBuilder
  private var tabPicker: some View {
    if dynamicTypeSize.isAccessibilitySize {
      tabs.pickerStyle(.menu).padding(.horizontal)
    } else {
      tabs.pickerStyle(.segmented)
    }
  }

  private var tabs: some View {
    Picker(selection: $tab) {
      ForEach(ExtensionsTab.allCases) { tab in
        Text(verbatim: l.shared(tab.labelKey)).tag(tab)
      }
    } label: {
      Text(verbatim: l.shared("settings.section.extensions"))
    }
  }

  @ToolbarContentBuilder
  private var toolbar: some ToolbarContent {
    ToolbarItemGroup(placement: .primaryAction) {
      switch tab {
      case .skills, .plugins:
        Button {
          updateAll()
        } label: {
          Label(l.shared("settings.extensions.updates.all"), systemImage: "arrow.triangle.2.circlepath")
            .pendingLabel(library.updatingAll)
        }
        .disabled(library.updatingAll)
      case .marketplace:
        Button {
          refreshAll()
        } label: {
          Label(l.shared("settings.extensions.marketplace.refreshAll"), systemImage: "arrow.clockwise")
            .pendingLabel(refreshingAll)
        }
        .disabled(refreshingAll)
      case .connectors:
        EmptyView()
      }
      Menu {
        Section(l.shared("settings.extensions.add.label")) {
          Button {
            sheet = .importPackage
          } label: {
            Label(l.shared("settings.extensions.add.import"), systemImage: "square.and.arrow.down")
          }
          Button {
            sheet = .addMarketplace
          } label: {
            Label(l.shared("settings.extensions.marketplace.add.title"), systemImage: "storefront")
          }
          Button {
            sheet = .newConnector(.blank)
          } label: {
            Label(l.shared("settings.extensions.connector.newTitle"), systemImage: "plus.square")
          }
          Button {
            sheet = .importMcpJson
          } label: {
            Label(l.shared("settings.extensions.mcpJson.title"), systemImage: "curlybraces")
          }
        }
        Section {
          Button {
            sheet = .support
          } label: {
            Label(l.shared("settings.extensions.group.support"), systemImage: "tablecells")
          }
        }
      } label: {
        Label(l.app("common.more"), systemImage: "ellipsis.circle")
      }
    }
  }

  /// A package was imported, installed or created: its tab is shown, its dialog closed, and a notice names it.
  private func added(_ how: String, _ pkg: ControlOutput.ExtensionPackage) {
    tab = pkg.kind == .plugin ? .plugins : pkg.kind == .connector ? .connectors : .skills
    sheet = nil
    toasts?.show(kind: "extensions", l.shared("settings.extensions.\(how)", l.isolated(pkg.name)))
  }

  /// Update all: what it did is a notice, each failure an error alert of its own; a press while it runs does nothing.
  private func updateAll() {
    Task {
      do {
        guard let done = try await library.updateAll(client: client) else { return }
        for failure in done.failures {
          client.report(failure.error, title: l.shared(ExtensionWords.updateFailedTitle(failure.package)))
        }
        guard done.updated > 0 || done.failures.isEmpty else { return }
        toasts?.show(
          kind: "extensions",
          done.updated > 0
            ? l.shared("settings.extensions.updates.done", done.updated)
            : l.shared("settings.extensions.updates.none"))
      } catch {
        client.report(
          error as? RequestError ?? .connectionLost, title: l.shared("settings.extensions.updates.checkFailedTitle"))
      }
    }
  }

  private func refresh(_ marketplace: ControlOutput.ExtensionMarketplace) async {
    refreshing.insert(marketplace.id)
    defer { refreshing.remove(marketplace.id) }
    await client.performAndWait(
      .refreshExtensionMarketplace(.init(marketplace: marketplace.id)),
      failureTitle: l.shared("settings.extensions.marketplace.refresh.failedTitle"))
  }

  /// Refresh all marketplaces: every catalogue read again, every row's Refresh turning for as long as it takes.
  private func refreshAll() {
    guard !refreshingAll else { return }
    refreshingAll = true
    let marketplaces = library.marketplaces
    Task {
      await withTaskGroup(of: Void.self) { group in
        for marketplace in marketplaces {
          group.addTask {
            await client.performAndWait(
              .refreshExtensionMarketplace(.init(marketplace: marketplace.id)),
              failureTitle: l.shared("settings.extensions.marketplace.refresh.failedTitle"))
          }
        }
      }
      refreshingAll = false
    }
  }
}

/// The tabs of the section.
enum ExtensionsTab: String, CaseIterable, Identifiable {
  case skills, plugins, connectors, marketplace

  var id: String { rawValue }

  var labelKey: String { "settings.extensions.tab.\(rawValue)" }

  var searchKey: String {
    switch self {
    case .marketplace: "settings.extensions.search.marketplaceLabel"
    case .connectors: "settings.extensions.search.connectorsLabel"
    default: "settings.extensions.search.label"
    }
  }
}

/// What the section has open over it: one sheet at a time, about one package or marketplace by id.
enum ExtensionSheet: Identifiable {
  case importPackage
  case addMarketplace
  case support
  case files(String, skill: ControlOutput.ExtensionSkill?)
  case rules(String)
  case versions(String)
  case delete(String)
  case marketplacePlugins(String)
  case removeMarketplace(String)
  case newConnector(ConnectorStart)
  case editConnector(String)
  case importMcpJson

  var id: String {
    switch self {
    case .importPackage: "import"
    case .addMarketplace: "add-marketplace"
    case .support: "support"
    case .files(let id, let skill): "files:\(id):\(skill?.dir ?? "")"
    case .rules(let id): "rules:\(id)"
    case .versions(let id): "versions:\(id)"
    case .delete(let id): "delete:\(id)"
    case .marketplacePlugins(let id): "plugins:\(id)"
    case .removeMarketplace(let id): "remove:\(id)"
    case .newConnector: "new-connector"
    case .editConnector(let id): "edit-connector:\(id)"
    case .importMcpJson: "import-json"
    }
  }
}

/// The message keys the section picks by a package's kind.
enum ExtensionWords {
  static func updateFailedTitle(_ pkg: ControlOutput.ExtensionPackage) -> String {
    pkg.kind == .plugin
      ? "settings.extensions.update.failedTitle.plugin" : "settings.extensions.update.failedTitle.skill"
  }

  static func enabledFailedTitle(_ pkg: ControlOutput.ExtensionPackage) -> String {
    "settings.extensions.enabled.failedTitle.\(ExtensionModel.wordedKind(pkg.kind))"
  }
}

/// A read's state in place of what it reads, the one view of it in the section and its sheets: loading, or its failure
/// titled and marked, with why and Try again. The failure is announced as the read turns to it, and again when a Try
/// again fails, and as it appears only where `announcesOnAppear` asks, not as any row appears, since a row of a lazy list appears again each time it is scrolled back into
/// view.
struct ReadStatus: View {
  var loading: String
  var failedTitle: String
  /// Why the read failed; nil while it is still loading.
  var failure: RequestError?
  var retrying: Bool
  /// Whether a failure already there as the view appears is announced too: for a tab's listing, which can fail while
  /// another tab is shown. A sheet's read starts as the sheet opens, so it never appears already failed.
  var announcesOnAppear = false
  var retry: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    Group {
      if let failure {
        VStack(alignment: .leading, spacing: 4) {
          Label {
            Text(verbatim: failedTitle).font(.headline)
          } icon: {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red).accessibilityHidden(true)
          }
          Footnote(text: l.failureSentence(failure))
        }
        .accessibilityElement(children: .combine)
        // A control of its own, outside the combined title and sentence.
        FailureDetails(l.failureDetail(failure))
        Button(action: retry) {
          Text(verbatim: l.shared("error.tryAgain")).pendingLabel(retrying)
        }
        .disabled(retrying)
      } else {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text(verbatim: loading).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
      }
    }
    .onAppear {
      if announcesOnAppear, failure != nil { AccessibilityNotification.Announcement(failedTitle).post() }
    }
    .onChange(of: Turn(failed: failure != nil, retrying: retrying)) { old, new in
      if new.failed, !old.failed || (old.retrying && !new.retrying) {
        AccessibilityNotification.Announcement(failedTitle).post()
      }
    }
  }

  /// Where the read stands, whose change into a failure is announced.
  private struct Turn: Equatable {
    var failed: Bool
    var retrying: Bool
  }

  /// A read's failure as its holder keeps it: the daemon's refusal, or, without one, the connection it was lost with.
  static func failure(refusal: DaemonError?) -> RequestError {
    refusal.map { .daemon($0) } ?? .connectionLost
  }

  /// A listing's failure as a read's; nil unless it failed.
  static func failure(_ status: ListingStatus, _ refusal: DaemonError?) -> RequestError? {
    status == .failed ? failure(refusal: refusal) : nil
  }

  /// A library listing's failure as a read's, worded by what it was: refused, lost with the connection, or never sent
  /// for want of one; nil unless it failed.
  static func failure(_ status: ListingStatus, error: RequestError?) -> RequestError? {
    status == .failed ? error ?? .connectionLost : nil
  }
}

/// A search that matched nothing: said on screen and announced as it appears, which is as the search or the tab changes:
/// it is the only row under the search field then, so it is never scrolled away and back.
struct NoMatch: View {
  @Environment(\.localizer) private var l

  var body: some View {
    Section {
      Label(l.shared("settings.extensions.search.none"), systemImage: "magnifyingglass")
        .foregroundStyle(.secondary)
        .announcedOnAppear(l.shared("settings.extensions.search.none"))
    }
  }
}
