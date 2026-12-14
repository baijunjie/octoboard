import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Settings' Skills, plugins and connectors section (`docs/product/skills-and-plugins-settings.md`), ported from the
/// desktop window's `settings/extensions/ExtensionsSection.tsx` as a remote window has it: the lead, the tabs
/// (Connectors, the first and the one it opens on, Skills, Plugins, Marketplace) with a search over the tab shown, and in
/// the toolbar Support by agent, Update all on the Skills and Plugins tabs or Refresh all marketplaces on the Marketplace
/// tab, and Add, offering only what adds to the tab shown (on Connectors a menu of New connector and Import MCP JSON, on
/// Skills and Plugins Import, on Marketplace Add marketplace). Every dialog is a sheet over Settings, about one package
/// or marketplace by id, so it follows the library and closes when its subject goes. The packages are listed again as
/// the app returns to the foreground, which rechecks the agents' own servers that take the place of the library's.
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
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass
  @Environment(\.scenePhase) private var scenePhase
  @State private var wasInBackground = false
  @State private var library = ExtensionLibrary()
  @State private var tab = ExtensionsTab.connectors
  @State private var query = ""
  @State private var sheet: ExtensionSheet?
  /// The section's presence, for failures of sheets already gone: said over the sheet open now, else over the section.
  @State private var presence = SheetPresence()
  @State private var heldFailures: [DialogFailure] = []
  /// The marketplaces whose catalogue is being read again from their row.
  @State private var refreshing: Set<String> = []
  @State private var refreshingAll = false

  var body: some View {
    Form {
      Section {
        tabPicker
          .listRowBackground(Color.clear)
          // At an accessibility text size the row holds only the menu, which takes the list's own inset.
          .listRowInsets(dynamicTypeSize.isAccessibilitySize ? nil : EdgeInsets())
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
    .task {
      #if DEBUG
        if DemoExtensions.importSource != nil, sheet == nil {
          tab = .skills
          sheet = .importPackage
        }
        if let place = DemoExtensions.queuedFailuresPlace, heldFailures.isEmpty {
          // Queued with the sheet asked for, they wait for it: the section says none while a sheet is open, and the
          // sheet says them once presented (`dialogFailures(inSheet:)`).
          if place == "sheet" {
            tab = .skills
            sheet = .importPackage
          }
          heldFailures = DemoExtensions.queuedFailures(l)
        }
      #endif
      await library.follow(client)
    }
    // Only a return from the background lists again, not a moment inactive (a system alert, the app switcher).
    .onChange(of: scenePhase) { _, now in
      if now == .background { wasInBackground = true }
      if now == .active, wasInBackground {
        wasInBackground = false
        Task { await library.listPackages(client) }
      }
    }
    .toolbar { toolbar }
    .sheet(item: $sheet) { sheet in
      ExtensionSheetContent(
        client: client, library: library, sheet: sheet, onAdded: added, onImported: imported,
        onMarketplaceAdded: {
          tab = .marketplace
          self.sheet = nil
        },
        onConnectorsCreated: { count in
          tab = .connectors
          self.sheet = nil
          toasts?.show(kind: "extensions", l.shared("settings.extensions.mcpJson.created", count))
        }, open: { self.sheet = $0 }, onClose: { self.sheet = nil }
      )
      .dialogFailures($heldFailures, inSheet: true)
    }
    // Said over the section only while no sheet is open over it, which says them instead: read as the body runs, so a
    // sheet closing runs it again.
    .heldFailures($heldFailures, presence: presence, showsHere: { [noSheet = sheet == nil] in noSheet })
  }

  /// The tabs as the system's segmented control, as the iOS app switches the views of a page
  /// (`docs/conventions/ui-standard.md`, "Settings pages"), or as a menu of them where the segments would cut their
  /// names short: at an accessibility text size, and wherever the names do not fit the width (a long translation on a
  /// compact phone).
  @ViewBuilder
  private var tabPicker: some View {
    if dynamicTypeSize.isAccessibilitySize {
      tabMenu(inset: nil)
    } else {
      // The segmented control reports more width than it needs, so its names say whether it fits, at the type of its
      // selected segment (13 pt semibold, which the control keeps at every text size) with the room a segment leaves
      // around its name (`SegmentsFit`); the control itself is what is laid out and drawn, edge to edge of the group.
      ViewThatFits(in: .horizontal) {
        SegmentsFit {
          ForEach(ExtensionsTab.allCases) { tab in
            Text(verbatim: l.shared(tab.labelKey)).font(.system(size: 13, weight: .semibold)).lineLimit(1)
              .padding(.horizontal, SegmentsFit.nameInset + SegmentsFit.pillMargin).hidden()
          }
          tabs.pickerStyle(.segmented)
        }
        // The row has no insets of its own here, for the segmented control, so the menu keeps the margin a grouped
        // row's text has on a compact phone, where a long translation leaves the names no room.
        tabMenu(inset: 16)
      }
    }
  }

  /// The tabs as a menu: the shown tab's name with the system's up-and-down chevron, `inset` in from the row's edges
  /// (none where the row keeps the list's own inset). Named for VoiceOver with the page's title and valued with the
  /// shown tab; Voice Control knows it by either.
  private func tabMenu(inset: CGFloat?) -> some View {
    let current = l.shared(tab.labelKey)
    return Menu {
      tabs.pickerStyle(.inline)
    } label: {
      HStack(spacing: 4) {
        Text(verbatim: current)
        Image(systemName: "chevron.up.chevron.down").imageScale(.small).accessibilityHidden(true)
      }
      .touchTarget()
    }
    .accessibilityLabel(Text(verbatim: l.shared("settings.section.extensions")))
    .accessibilityValue(Text(verbatim: current))
    .accessibilityInputLabels([Text(verbatim: current), Text(verbatim: l.shared("settings.section.extensions"))])
    .padding(.horizontal, inset ?? 0)
    .frame(maxWidth: .infinity, alignment: .leading)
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

  /// Support by agent and the tab's own actions, the tab's way to add at the end. On a compact width, where a tab has
  /// two actions beside Support, those three are one More menu, so the inline title is not cut short.
  @ToolbarContentBuilder
  private var toolbar: some ToolbarContent {
    ToolbarItemGroup(placement: .primaryAction) {
      if horizontalSizeClass == .compact && tab != .connectors {
        Menu {
          secondaryActions
        } label: {
          // Update all or Refresh all, in the menu, shows its run on the menu's button, which keeps its name. A toolbar
          // menu draws its label's symbol alone, neither `pendingLabel`'s overlay nor a spinner as a label's icon, so
          // the spinner is the whole label meanwhile.
          if secondaryRunning {
            ProgressView()
              .accessibilityLabel(Text(verbatim: l.app("common.more")))
              .accessibilityAddTraits(.updatesFrequently)
          } else {
            Label(l.app("common.more"), systemImage: "ellipsis.circle")
          }
        }
      } else {
        secondaryActions
      }
      addAction
    }
  }

  /// Whether the tab's action beside Support (Update all, Refresh all) runs.
  private var secondaryRunning: Bool {
    switch tab {
    case .skills, .plugins: library.updatingAll
    case .marketplace: refreshingAll
    case .connectors: false
    }
  }

  @ViewBuilder
  private var secondaryActions: some View {
    Button {
      sheet = .support
    } label: {
      Label(l.shared("settings.extensions.group.support"), systemImage: "tablecells")
    }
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
  }

  @ViewBuilder
  private var addAction: some View {
    switch tab {
    case .skills, .plugins:
      Button {
        sheet = .importPackage
      } label: {
        Label(l.shared("settings.extensions.add.import"), systemImage: "plus")
      }
    case .marketplace:
      Button {
        sheet = .addMarketplace(source: "")
      } label: {
        Label(l.shared("settings.extensions.marketplace.add.title"), systemImage: "plus")
      }
    case .connectors:
      Menu {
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
      } label: {
        Label(l.shared("settings.extensions.add.label"), systemImage: "plus")
      }
    }
  }

  /// A package was imported, installed or created: its tab is shown, its dialog closed, and a notice names it.
  private func added(_ how: String, _ pkg: ControlOutput.ExtensionPackage) {
    tab = pkg.kind == .plugin ? .plugins : pkg.kind == .connector ? .connectors : .skills
    sheet = nil
    toasts?.show(kind: "extensions", l.shared("settings.extensions.\(how)", l.isolated(pkg.name)))
  }

  /// What one Import brought in: one package as `added` says it; several skills ticked from a source show the Skills
  /// tab, with one notice of how many were imported.
  private func imported(_ packages: [ControlOutput.ExtensionPackage]) {
    if packages.count == 1 { return added("imported", packages[0]) }
    sheet = nil
    tab = .skills
    toasts?.show(kind: "extensions", l.shared("settings.extensions.importedMany", packages.count))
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
  case connectors, skills, plugins, marketplace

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
  /// Add marketplace, its field starting with `source` (a source the Import sheet found to be a marketplace).
  case addMarketplace(source: String)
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
  /// The status details of a connector's server, or of the plugin's MCP server named.
  case serverDetails(String, server: String?)
  case configurePluginServer(String, server: String)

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
    case .serverDetails(let id, let server): "details:\(LibraryServer.key(id, server))"
    case .configurePluginServer(let id, let server): "configure:\(LibraryServer.key(id, server))"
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

/// A segmented control, its last subview, as wide as segments of equal width need to show each of its other subviews
/// (its names, hidden, each with the room around it in a segment) whole: the widest times their count, with the
/// control's own inset, or the width offered where that is more. The control alone is drawn, over the whole frame, and
/// its height is the frame's.
private struct SegmentsFit: Layout {
  /// The room the segmented control leaves, measured on iOS 26: between a segment's name and its selected pill, and
  /// between the pill and the segment's edge, on each side of a name; and between the control's edge and its first and
  /// last segment.
  static let nameInset: CGFloat = 2
  static let pillMargin: CGFloat = 1
  static let controlInset: CGFloat = 2

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let control = subviews.last else { return .zero }
    let names = subviews.dropLast().map { $0.sizeThatFits(.unspecified).width }
    let needed = (names.max() ?? 0) * CGFloat(names.count) + 2 * Self.controlInset
    let width = max(needed, proposal.width ?? 0)
    return CGSize(width: width, height: control.sizeThatFits(ProposedViewSize(width: width, height: nil)).height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard let control = subviews.last else { return }
    for name in subviews.dropLast() { name.place(at: bounds.origin, proposal: .unspecified) }
    control.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}
