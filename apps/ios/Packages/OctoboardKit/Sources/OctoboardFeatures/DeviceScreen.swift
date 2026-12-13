import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// The screen of one connected device: its connection state while it has no state to show, otherwise the main screen
/// in the layout the window's width calls for, in the language the daemon holds.
struct DeviceScreen: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  var onShowDevices: () -> Void
  @State private var sheets = SheetPresenter()
  @State private var panelModels = PanelModels()
  @Environment(\.toasts) private var toasts

  var body: some View {
    let localizer = Localizer.of(client)
    Group {
      if case .incompatible(let generation, let version) = client.state {
        IncompatibleView(client: client, generation: generation, version: version, onShowDevices: onShowDevices)
      } else if client.store.hasSnapshot {
        MainScreen(client: client, navigation: $navigation, onShowDevices: onShowDevices)
          .devicePrompts(client: client, navigation: $navigation)
          // The daemon sends no scheduled task in its snapshot: they are listed after each one, for the sidebar's
          // count, the requests that name a task and the page.
          .task(id: client.store.snapshots) { await client.scheduledTasks.refresh(client) }
          #if DEBUG
            .task {
              if UserDefaults.standard.bool(forKey: "demoToast") {
                toasts?.show(kind: "demo", localizer.shared("sidebar.project.pushed"))
              }
              if let name = DemoDevices.takeSheetName(),
                let route = DemoDevices.sheet(name, client: client, navigation: $navigation)
              {
                sheets.present(route)
              }
            }
          #endif
      } else {
        ConnectionView(client: client, onShowDevices: onShowDevices)
      }
    }
    .presentingSheets(sheets, localizer: localizer, toasts: toasts)
    // An alert's remedy asked for Settings at Agent accounts on this device. It takes the place of the sheet open,
    // whatever it is (the dialog whose failure offered it, or Settings on another page), as the desktop's remedy
    // acknowledges the alert and opens Settings from anywhere.
    .onChange(of: client.settingsRequest, initial: true) { _, request in
      guard let request else { return }
      client.settingsRequest = nil
      sheets.present(
        SettingsDialogs.settings(client: client, section: .accounts, addAgent: request.addAgent, replacing: true))
    }
    // An alert's remedy asked for Change model for a session of this device.
    .onChange(of: client.modelChangeRequest, initial: true) { _, id in
      guard let id else { return }
      client.modelChangeRequest = nil
      guard let session = client.store.sessions[id] else { return }
      sheets.present(SessionChangeDialogs.changeModel(client: client, session: session))
    }
    .environment(\.deviceClient, client)
    // A run's notification was tapped: the Scheduled tasks page opens on its task once the device can show it and no
    // other sheet is open, so a dialog's or a form's unsaved changes are never dropped for it.
    .onChange(
      of: client.store.hasSnapshot && sheets.current == nil ? client.taskPageRequest : nil, initial: true
    ) { _, task in
      guard let task else { return }
      client.taskPageRequest = nil
      sheets.present(ScheduledTaskDialogs.page(client: client, navigation: $navigation, task: task))
    }
    .environment(\.panelModels, panelModels)
    .environment(\.localizer, localizer)
    .environment(\.locale, localizer.locale)
    .environment(\.layoutDirection, localizer.layoutDirection)
  }
}

/// The top bar and the selected session's view, with the sidebar and the panels docked beside it in a wide window or
/// sliding in over it in a narrow one.
private struct MainScreen: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  var onShowDevices: () -> Void
  @Environment(\.panelModels) private var panelModels

  var body: some View {
    GeometryReader { proxy in
      let narrow = Self.isNarrow(width: proxy.size.width)
      Group {
        if narrow {
          NarrowLayout(client: client, navigation: $navigation, width: proxy.size.width, onShowDevices: onShowDevices)
        } else {
          WideLayout(client: client, navigation: $navigation, width: proxy.size.width, onShowDevices: onShowDevices)
        }
      }
      .environment(\.paneLayout, PaneLayout(narrow: narrow))
      .environment(\.selectedSessionID, navigation.selectedSession)
      // Only a window that narrows floats a panel: on an iPhone, which is never wide, the stacks of the wide layout
      // do not put a panel over the session view when the app opens.
      .onChange(of: narrow) { _, narrow in
        let panels = availablePanels(client, navigation: navigation, models: panelModels)
        if narrow { navigation.becameNarrow(panels: panels) } else { navigation.becameWide() }
      }
      // A project session's pages are listed when it is selected, and again after each snapshot (pages are not in
      // one), so its Report panel is offered only while it has some.
      .task(id: ReportListing(session: selectedProjectSession, snapshots: client.store.snapshots)) {
        guard let session = selectedProjectSession else { return }
        await client.reports.list(session, on: client)
      }
      .onChange(of: selectedProjectSession.map { client.reports.arrivals[$0] ?? 0 }) { old, new in
        guard let session = selectedProjectSession, let new, new > (old ?? 0) else { return }
        navigation.reportArrived(for: session, layout: PaneLayout(narrow: narrow))
      }
      .onChange(of: selectedProjectSession.map(client.reports.offers)) { old, new in
        if old == true && new == false { navigation.reportWent() }
      }
    }
    .onChange(of: client.store.orderedConsoles.map(\.id), initial: true) { _, consoles in
      // Show a console when none is shown or the one shown was deleted.
      if navigation.consoleID.map({ !consoles.contains($0) }) ?? true, let first = consoles.first {
        navigation.showConsole(first, sessions: client.store.sessions)
      }
    }
  }

  /// The selected session, where it is a project session: the one whose Report panel its project's pane can carry.
  private var selectedProjectSession: String? {
    guard let id = navigation.selectedSession, client.store.sessions[id]?.projectId != nil else { return nil }
    return id
  }

  /// An iPhone always takes the sliding layout; an iPad window takes it at 768 points and below.
  static func isNarrow(width: CGFloat) -> Bool {
    #if canImport(UIKit)
      if UIDevice.current.userInterfaceIdiom == .phone { return true }
    #endif
    return Docking.isNarrow(width: width)
  }
}

private let paneAnimation = Animation.timingCurve(0.2, 0, 0, 1, duration: 0.24)

/// The narrow layout: the session view at full width, with at most one overlay, the sidebar from the leading edge or
/// one panel from the trailing edge, each over a dimmed background; swipes open, close and switch them.
private struct NarrowLayout: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  var width: CGFloat
  var onShowDevices: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.panelModels) private var panelModels
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// VoiceOver focus over the overlays: into one as it opens, back to its toggle as it closes.
  @AccessibilityFocusState private var paneFocus: PaneFocus?

  var body: some View {
    let owner = client.store.existing(navigation.owner)
    let panels = availablePanels(client, navigation: navigation, models: panelModels)
    NavigationStack {
      ZStack {
        // Beneath an overlay the session view takes neither touches nor VoiceOver, as beneath a modal.
        SessionArea(client: client, navigation: $navigation)
          .allowsHitTesting(navigation.overlay == nil)
          .accessibilityHidden(navigation.overlay != nil)
        if navigation.overlay != nil {
          Color.black.opacity(0.28)
            .ignoresSafeArea(edges: .bottom)
            .onTapGesture { explicitly(owner) { navigation.overlay = nil } }
            .accessibilityLabel(l.shared(navigation.overlay == .sidebar ? "titleBar.sidebar.hide" : "panel.close"))
            .accessibilityAddTraits(.isButton)
            .transition(.opacity)
        }
        if navigation.overlay == .sidebar {
          HStack(spacing: 0) {
            SidebarView(
              client: client, navigation: $navigation,
              onSelect: { withAnimation(reduceMotion ? nil : paneAnimation) { navigation.overlay = nil } },
              onShowDevices: onShowDevices
            )
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .shadow(color: .black.opacity(0.15), radius: 10)
            .frame(width: min(328, width - 48 - 8))
            .padding(4)
            Spacer(minLength: 0)
          }
          .transition(.slideFade(edge: .leading))
        }
        if case .panel(let kind) = navigation.overlay, panels.offered.contains(kind), let owner {
          HStack(spacing: 0) {
            Spacer(minLength: 0)
            PanelCard(client: client, kind: kind, owner: owner) {
              explicitly(owner) { navigation.overlay = nil }
            }
            .frame(width: max(0, width - (width < 390 ? 24 : 48) - 8))
            .padding(4)
          }
          .transition(.slideFade(edge: .trailing))
          .id(kind)
        }
      }
      .toolbar {
        TopBarContent(
          client: client, navigation: navigation, offered: panels.offered, barWidth: width, narrow: true,
          sidebarShown: navigation.overlay == .sidebar,
          toggleSidebar: { withAnimation(reduceMotion ? nil : paneAnimation) { navigation.toggleSidebarOverlay() } },
          isOnScreen: { navigation.overlay == .panel($0) },
          togglePanel: { kind in explicitly(owner) { navigation.toggleFloatingPanel(kind) } })
      }
      .navigationBarTitleDisplayModeInline()
      .environment(\.paneFocus, $paneFocus)
    }
    // Focus that was inside an overlay goes back to the button that toggles it, whichever way it closed.
    .onChange(of: navigation.overlay) { old, new in
      guard new == nil, let old else { return }
      switch old {
      case .sidebar: paneFocus = .sidebarToggle
      case .panel: paneFocus = .panelMenu
      }
    }
    .sideSwipes(enabled: true) { direction in
      explicitly(owner) {
        navigation.swipe(direction, panels: panels, hasConsole: navigation.consoleID != nil)
      }
    }
  }

  /// Makes a change the person asked for; one that dismisses the Terminal panel is an explicit close of it, which may
  /// close the project's idle shells. Replacing it with another panel is not.
  private func explicitly(_ owner: PaneOwner?, _ change: () -> Void) {
    let terminalShown = navigation.overlay == .panel(.terminal)
    withAnimation(reduceMotion ? nil : paneAnimation) { change() }
    if terminalShown && navigation.overlay == nil { terminalPanelClosed(client, owner: owner, l: l) }
  }
}

/// The wide layout: the sidebar docked at the leading side while the user keeps it shown, the session view, and the
/// open panels docked at the trailing side where there is room, floating over the session view otherwise.
private struct WideLayout: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  var width: CGFloat
  var onShowDevices: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.panelModels) private var panelModels
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// The session area's width, its top bar's, between the docked sidebar and the docked panels.
  @State private var barWidth: CGFloat?

  /// The window's layout, which says how many cards still dock.
  private var layout: PaneLayout {
    PaneLayout(narrow: false, width: Double(width), sidebarDocked: navigation.sidebarDocked)
  }

  var body: some View {
    let owner = client.store.existing(navigation.owner)
    let panels = availablePanels(client, navigation: navigation, models: panelModels)
    let open = owner == nil ? [] : navigation.openPanels(panels)
    let docked = layout.docks(cards: open.count)
    HStack(spacing: 0) {
      if navigation.sidebarDocked {
        SidebarView(client: client, navigation: $navigation, onShowDevices: onShowDevices)
          .frame(width: 300)
          .transition(.move(edge: .leading))
        Divider()
      }
      NavigationStack {
        let floating = !docked && navigation.floatingGroupRevealed && !open.isEmpty && owner != nil
        ZStack(alignment: .trailing) {
          SessionArea(client: client, navigation: $navigation)
            .accessibilityHidden(floating)
          if floating, let owner {
            Color.black.opacity(0.2)
              .onTapGesture {
                withAnimation(reduceMotion ? nil : paneAnimation) { navigation.floatingGroupRevealed = false }
              }
              .accessibilityLabel(l.shared("panel.close"))
              .accessibilityAddTraits(.isButton)
              .transition(.opacity)
            PanelGroup(client: client, owner: owner, panels: open) { kind in
              toggle(kind, docked: false, owner: owner, panels: panels)
            }
            .frame(width: PanelGroup.width(cards: open.count))
            .transition(.slideFade(edge: .trailing))
          }
        }
        .toolbar {
          TopBarContent(
            client: client, navigation: navigation, offered: panels.offered, barWidth: barWidth,
            sidebarShown: navigation.sidebarDocked,
            toggleSidebar: {
              withAnimation(reduceMotion ? nil : paneAnimation) { navigation.sidebarDocked.toggle() }
            },
            isOnScreen: { navigation.isOnScreen($0, panels: panels, docked: docked) },
            togglePanel: { kind in toggle(kind, docked: docked, owner: owner, panels: panels) })
        }
        .navigationBarTitleDisplayModeInline()
      }
      .onGeometryChange(for: CGFloat.self) {
        $0.size.width
      } action: {
        barWidth = $0
      }
      if docked && !open.isEmpty, let owner {
        Divider()
        PanelGroup(client: client, owner: owner, panels: open) { kind in
          toggle(kind, docked: true, owner: owner, panels: panels)
        }
        .frame(width: PanelGroup.width(cards: open.count))
        .background(Color.secondary.opacity(0.06))
        .transition(.move(edge: .trailing))
      }
    }
    .environment(
      \.paneLayout,
      PaneLayout(narrow: false, docked: docked, width: Double(width), sidebarDocked: navigation.sidebarDocked))
  }

  /// Toggles a panel; closing the Terminal panel is an explicit close of it, which may close the project's idle shells.
  private func toggle(_ kind: PanelKind, docked: Bool, owner: PaneOwner?, panels: PanelAvailability) {
    let wasOpen = navigation.openPanels(panels).contains(.terminal)
    let layout = layout
    withAnimation(reduceMotion ? nil : paneAnimation) {
      navigation.togglePanel(kind, panels: panels, docks: layout.docks(cards:))
    }
    if kind == .terminal && wasOpen && !navigation.openPanels(panels).contains(.terminal) {
      terminalPanelClosed(client, owner: owner, l: l)
    }
  }
}

/// What the listing of the selected project session's pages follows: the session, and each snapshot.
private struct ReportListing: Hashable {
  var session: String?
  var snapshots: Int
}

/// The panels the right pane's owner offers now: a project's Report panel while its selected session has pages, and
/// Processes skipped by a swipe while its list is known to be empty.
@MainActor
private func availablePanels(_ client: DeviceClient, navigation: NavigationState, models: PanelModels?)
  -> PanelAvailability
{
  let store = client.store
  let owner = store.existing(navigation.owner)
  var projectReport = false
  if case .project(let project) = owner, let id = navigation.selectedSession,
    store.sessions[id]?.projectId == project
  {
    projectReport = client.reports.offers(id)
  }
  var processesEmpty = false
  if let owner, let model: ProcessesModel = models?.existing(ProcessesModel.key(owner)) {
    processesEmpty = ProcessList.isKnownEmpty(
      loaded: model.phase == .loaded, filtered: model.filter != nil, trees: model.trees, removed: model.removed)
  }
  return store.panels(for: owner, projectReport: projectReport, processesEmpty: processesEmpty)
}

/// Closes the shells an explicit close of a project's Terminal panel closes (`docs/product/terminal-panel.md`,
/// "Closing the panel"), in the background; a failure raises an error alert.
@MainActor
private func terminalPanelClosed(_ client: DeviceClient, owner: PaneOwner?, l: Localizer) {
  guard case .project(let project) = owner else { return }
  for close in ShellTabs.closesWithPanel(project, in: client.store) {
    client.perform(.closeShellTerminal(close), failureTitle: l.shared("shellTerminal.closeFailedTitle"))
  }
}

/// The top bar: the sidebar button at the leading end, the selected session's breadcrumb, and the owner's panel
/// toggles at the trailing end, with the session's view switch (`SessionViewSwitch`) after them. In the narrow layout
/// the switch stands beside the sidebar button instead and the toggles fold into one More menu (`PanelMenu`), so the
/// centred title keeps room between the two ends. In either
/// layout the title is given the width the bar leaves it (`TopBarLayout`), truncating rather than being dropped by the
/// bar with its status glyph: a wide layout's bar narrows too, between a docked sidebar and docked panels.
private struct TopBarContent: ToolbarContent {
  let client: DeviceClient
  var navigation: NavigationState
  var offered: [PanelKind]
  /// The bar's width; nil until it is measured, the title then taking its own width.
  var barWidth: CGFloat?
  /// Whether this is the narrow layout's bar, where the view switch stands beside the sidebar button.
  var narrow = false
  var sidebarShown: Bool
  var toggleSidebar: () -> Void
  var isOnScreen: (PanelKind) -> Bool
  var togglePanel: (PanelKind) -> Void
  @Environment(\.localizer) private var l

  /// The selected session, where its view shows (no archive view over it).
  private var shownSession: ControlOutput.Session? {
    guard navigation.archive == nil, let id = navigation.selectedSession else { return nil }
    return client.store.sessions[id]
  }

  var body: some ToolbarContent {
    let session = shownSession
    let switchShown = SessionViewSwitch.isShown(client: client, session: session)
    let switchLeading = switchShown && narrow
    ToolbarItemGroup(placement: .topBarLeadingCompat) {
      Button(action: toggleSidebar) {
        Image(systemName: "sidebar.leading")
      }
      .accessibilityLabel(l.shared(sidebarShown ? "titleBar.sidebar.hide" : "titleBar.sidebar.show"))
      .paneFocus(.sidebarToggle)
      if switchLeading, let session { SessionViewSwitch(client: client, session: session) }
    }
    ToolbarItem(placement: .principal) {
      Breadcrumb(
        client: client, sessionID: navigation.selectedSession,
        maxWidth: barWidth.map { width in
          CGFloat(
            TopBarLayout.titleWidth(
              barWidth: Double(width), leading: switchLeading ? 2 : 1,
              trailing: (narrow ? min(offered.count, 1) : offered.count) + (switchShown && !switchLeading ? 1 : 0)))
        })
    }
    ToolbarItemGroup(placement: .topBarTrailingCompat) {
      if narrow {
        PanelMenu(offered: offered, isOnScreen: isOnScreen, toggle: togglePanel)
      } else {
        PanelToggles(offered: offered, isOnScreen: isOnScreen, toggle: togglePanel)
      }
      if switchShown && !switchLeading, let session { SessionViewSwitch(client: client, session: session) }
    }
  }
}

/// The selected session's status glyph and title; the glyph is named after the status, nothing else saying it.
private struct Breadcrumb: View {
  let client: DeviceClient
  var sessionID: String?
  /// The widest it may be, past which the title truncates; nil leaves it its own width.
  var maxWidth: CGFloat?
  @Environment(\.localizer) private var l

  var body: some View {
    if let maxWidth {
      CappedWidth(maxWidth: maxWidth) { content }
    } else {
      content
    }
  }

  @ViewBuilder private var content: some View {
    if let id = sessionID, let session = client.store.sessions[id] {
      let status = client.store.statuses.shown(session)
      HStack(spacing: 6) {
        StatusGlyph(status)
          .accessibilityElement()
          .accessibilityLabel(l.shared(status.labelKey))
          .accessibilityAddTraits(.isImage)
        Text(verbatim: SessionFormat.title(session))
          .font(.headline)
          .lineLimit(1)
      }
    } else {
      Text(verbatim: client.name).font(.headline).lineLimit(1)
    }
  }
}

/// Its content no wider than `maxWidth`, its ideal width included: the bar drops a title item whose ideal width does
/// not fit between its buttons, so a long title (which `frame(maxWidth:)` caps only once laid out) took the status
/// glyph with it. Proposed `maxWidth`, the title truncates and the glyph keeps its place.
private struct CappedWidth: Layout {
  var maxWidth: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let content = subviews.first else { return .zero }
    let ideal = content.sizeThatFits(.unspecified)
    let width = min(ideal.width, maxWidth, proposal.width ?? .infinity)
    return content.sizeThatFits(ProposedViewSize(width: width, height: proposal.height))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(
      at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center,
      proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
  }
}

/// Where the selected session's view goes (`SessionContent`), or the archive view while one is open.
/// Banners of a connection that is being restored, or was lost, sit at its top over the state last received.
private struct SessionArea: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l

  var body: some View {
    Group {
      if let target = navigation.archive {
        ArchiveView(client: client, target: target, navigation: $navigation)
      } else if let id = navigation.selectedSession, let session = client.store.sessions[id] {
        SessionContent(client: client, session: session, navigation: $navigation)
      } else if let reason = NoAgentState.reason(
        providers: client.store.providers, added: client.store.settings?.addedAgents,
        availability: client.store.agentAvailability)
      {
        NoAgentView(reason: reason, client: client)
      } else {
        ContentUnavailableView(
          l.app("session.none.title"), systemImage: "rectangle.on.rectangle.slash",
          description: Text(verbatim: l.app("session.none.message")))
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .safeAreaInset(edge: .top, spacing: 0) {
      ConnectionBanner(client: client)
    }
  }
}

extension AnyTransition {
  /// The overlay's entrance: a 40-point slide from `edge` while fading in.
  static func slideFade(edge: HorizontalEdge) -> AnyTransition {
    .modifier(
      active: SlideFade(offset: edge == .leading ? -40 : 40, opacity: 0),
      identity: SlideFade(offset: 0, opacity: 1))
  }
}

private struct SlideFade: ViewModifier {
  var offset: CGFloat
  var opacity: Double

  func body(content: Content) -> some View {
    content.offset(x: offset).opacity(opacity)
  }
}

extension View {
  func navigationBarTitleDisplayModeInline() -> some View {
    #if canImport(UIKit)
      navigationBarTitleDisplayMode(.inline)
    #else
      self
    #endif
  }
}

extension ToolbarItemPlacement {
  static var topBarLeadingCompat: ToolbarItemPlacement {
    #if canImport(UIKit)
      .topBarLeading
    #else
      .navigation
    #endif
  }

  static var topBarTrailingCompat: ToolbarItemPlacement {
    #if canImport(UIKit)
      .topBarTrailing
    #else
      .primaryAction
    #endif
  }
}
