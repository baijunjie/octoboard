import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension DeviceClient {
  func expandedQuestions(in navigation: NavigationState) -> PendingQuestions? {
    guard navigation.archive == nil, let id = navigation.detailSession,
      let session = store.sessions[id], let questions = self.questions.offered(session), !questions.collapsed
    else { return nil }
    return questions
  }
}

/// The screen of one connected device: its connection state while it has no state to show, otherwise the main screen
/// in the layout the window's width calls for.
struct DeviceScreen: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  /// The same, for the environment.
  let viewerNavigation: HeldBinding<NavigationState>
  var onSnapshot: () -> Void
  var onShowDevices: () -> Void
  var onCoverChange: (Bool) -> Void
  @State private var sheets = SheetPresenter()
  @State private var questions = ScreenQuestions()
  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @Environment(\.homeSidebar) private var homeSidebar
  @State private var windowSize = CGSize.zero
  @State private var questionsCovering = false
  @State private var detailPresented = false
  @Environment(\.localizer) private var appLocalizer
  let panelModels: PanelModels
  let isActive: Bool
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.savedDevices) private var saved
  @Environment(\.toasts) private var toasts

  var body: some View {
    let localizer = appLocalizer.withDevice(client)
    Group {
      if case .incompatible(let generation, let version) = client.state {
        IncompatibleView(client: client, generation: generation, version: version, onShowDevices: onShowDevices)
      } else if client.store.hasSnapshot {
        deviceView
          .transformPreference(LoadingRequest.self) { request in
            guard isActive, !client.state.offersRetry else {
              request = nil
              return
            }
            if case .reconnecting(let problem) = client.state {
              let address = saved?.address(clientID: client.id) ?? client.name
              request = LoadingRequest(
                message: localizer.shared("remoteDaemons.state.reconnecting"),
                detail: problem.map { localizer.reason($0, name: client.name, address: address) })
            }
          }
          .askingMerges(questions, client: client, isActive: isActive && !questionsCovering)
          .devicePrompts(client: client, isActive: isActive && !questionsCovering)
          .modifier(
            QuestionPresentation(
              client: client, selected: navigation.detailSession,
              available: isActive && !usesHomeColumns && detailPresented && navigation.archive == nil
                && navigation.panel == nil && sheets.current == nil
                // Never closed once up: only its coming up waits for a question open or about to be.
                && (questionsCovering || (!questions.isAsking && !questions.expectsMerge)),
              covering: $questionsCovering)
          )
          // Requests naming a scheduled task need records the daemon lists separately from its snapshot.
          .task(id: client.store.snapshots) { await client.scheduledTasks.refresh(client) }
          #if DEBUG
            .task(id: isActive) {
              guard isActive else { return }
              if UserDefaults.standard.bool(forKey: "demoToast") {
                toasts?.success(kind: "demo", localizer.shared("sidebar.project.pushed"))
              }
              if let message = UserDefaults.standard.string(forKey: "demoNotice") {
                toasts?.show(Toast(kind: "demo-notice", title: "octoboard", message: message, session: "s-sidebar"))
              }
              // An iPad builds this screen again as its window settles, which loses a sheet shown before that: the wait
              // ends with the first screen, leaving the sheet to the next.
              do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
              if let name = DemoDevices.takeSheetName(),
                let route = DemoDevices.sheet(name, client: client, navigation: $navigation)
              {
                sheets.present(route)
              }
            }
          #endif
      } else {
        ConnectionView(client: client, isActive: isActive, onShowDevices: onShowDevices)
      }
    }
    .presentingSheets(sheets, localizer: localizer)
    .onChange(
      of: sheets.current != nil || questionsCovering
        || inlineQuestions != nil
        || ((!usesHomeColumns || panelLayout == .covering || navigation.panelDetail) && navigation.panel != nil),
      initial: true
    ) { _, covered in
      onCoverChange(covered)
    }
    .environment(
      \.reportVisible,
      isActive && scenePhase == .active && navigation.panel == .report && sheets.current == nil && !questionsCovering
        && inlineQuestions == nil && navigation.archive == nil
    )
    .environment(\.screenQuestions, questions)
    .environment(\.deviceClient, client)
    .opensLoopbackPages(of: client)
    .onChange(of: client.store.snapshots, initial: true) { _, _ in onSnapshot() }
    .environment(\.panelModels, panelModels)
    .environment(\.localizer, localizer)
  }

  private var panelLayout: PanelColumns.Layout {
    PanelColumns.layout(window: windowSize, sidebarHidden: homeSidebar?.binding.wrappedValue == .detailOnly)
  }

  private var inlineQuestions: PendingQuestions? {
    usesHomeColumns ? client.expandedQuestions(in: navigation) : nil
  }

  private var sidebar: some View {
    SidebarView(client: client, navigation: $navigation)
      .safeAreaInset(edge: .top, spacing: 0) { ConnectionBanner(client: client) }
      .navigationBarTitleDisplayModeInline()
  }

  private var deviceView: some View {
    ZStack {
      if usesHomeColumns {
        TabletDetail(client: client, navigation: $navigation, layout: panelLayout, questions: inlineQuestions) {
          sidebar
        } archive: { target in
          archive(target)
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                CloseButton { navigation.closeArchive() }
              }
            }
        }
      } else {
        NavigationStack {
          sidebar.navigationDestination(isPresented: $detailPresented) {
            if let target = navigation.archive {
              archive(target)
            } else {
              NarrowLayout(client: client, navigation: $navigation, viewerNavigation: viewerNavigation)
            }
          }
        }
      }
    }
    .background {
      // Measure outside the keyboard safe area without opting the composer out of keyboard avoidance.
      GeometryReader { proxy in
        Color.clear.onChange(of: proxy.size, initial: true) { _, size in windowSize = size }
      }
      .ignoresSafeArea(.keyboard)
    }
    .onChange(of: !usesHomeColumns && navigation.showsDetail, initial: true) { _, open in
      detailPresented = open
    }
    .onChange(of: detailPresented) { _, open in
      guard !open, !usesHomeColumns, navigation.showsDetail else { return }
      if navigation.panelDetail, navigation.panel == .terminal {
        terminalPanelClosed(client, owner: client.store.existing(navigation.owner), l: appLocalizer.withDevice(client))
      }
      navigation.closeDetail()
    }
    .onChange(of: usesHomeColumns && !navigation.showsDetail ? navigation.selectedSession : nil, initial: true) {
      _, id in
      if let session = client.store.visibleSession(id) { navigation.selectSession(session) }
    }
    .onChange(of: client.store.orderedWorkspaces.map(\.id)) { _, workspaces in
      // Show a workspace when none is shown or the one shown was deleted.
      if navigation.workspaceID.map({ !workspaces.contains($0) }) ?? true, let first = workspaces.first {
        navigation.showWorkspace(first, sessions: client.store.sessions)
      }
    }
    .onChange(of: navigation.detailSession.flatMap { client.store.sessions[$0]?.id }) { old, new in
      if old != nil && new == nil && navigation.detailSession != nil { navigation.closeDetail() }
    }
    .onChange(of: navigation.panel != nil && client.store.existing(navigation.owner) == nil) { _, missing in
      if missing { navigation.panel = nil }
    }
    .onChange(of: navigation.panel) { _, panel in
      if panel == nil, let id = navigation.detailSession, let session = client.store.sessions[id] {
        navigation.owner = .own(of: session)
      }
    }
    .environment(\.selectedSessionID, navigation.detailSession)
    .environment(\.viewerNavigation, viewerNavigation)
    // A project session's pages are listed when it is selected, and again after each snapshot (pages are not in
    // one), so its Report panel is offered only while it has some.
    .task(id: ReportListing(session: navigation.detailSession, snapshots: client.store.snapshots)) {
      guard let session = navigation.detailSession,
        selectedProjectSession != nil || client.reports.unseenCount(for: session) > 0
      else { return }
      await client.reports.list(session, on: client)
    }
    .onChange(of: selectedProjectSession.map(client.reports.arrivalCount)) { old, new in
      guard let session = selectedProjectSession, let new, new.rose(since: old) else { return }
      if usesHomeColumns && panelLayout != .covering && inlineQuestions == nil {
        navigation.reportArrived(for: session)
      }
    }
    .onChange(of: selectedProjectSession.map(client.reports.offers)) { old, new in
      if old == true && new == false { navigation.reportWent() }
    }
  }

  private func archive(_ target: NavigationState.ArchiveTarget) -> some View {
    ArchiveView(client: client, target: target, navigation: $navigation)
      .safeAreaInset(edge: .top, spacing: 0) { ConnectionBanner(client: client) }
      .navigationBarTitleDisplayModeInline()
  }

  /// The selected session, where it is a project session: the one whose Report panel its project's pane can carry.
  private var selectedProjectSession: String? {
    guard let id = navigation.detailSession, client.store.sessions[id]?.projectId != nil else { return nil }
    return id
  }

}

private struct NarrowLayout: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let viewerNavigation: HeldBinding<NavigationState>
  @Environment(\.localizer) private var l
  @AccessibilityFocusState private var menuFocused: Bool
  @AccessibilityFocusState private var toggleFocused: PanelKind?

  var body: some View {
    let panels = availablePanels(client, navigation: navigation)
    if navigation.panelDetail {
      // A project menu can open a panel straight from the list, with no session underneath.
      panelPage
    } else {
      let title = navigation.detailSession.flatMap { client.store.sessions[$0] }.map(SessionFormat.title) ?? client.name
      SessionArea(client: client, navigation: $navigation, reachable: navigation.panel == nil)
        .navigationTitle(Text(verbatim: title))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .principal) {
            SidebarText(title).font(.headline).accessibilityAddTraits(.isHeader)
          }
          TopBarContent(
            client: client, navigation: navigation, offered: panels.offered,
            content: navigation.panel == nil ? .session : .panel, menuFocus: $menuFocused, reportFocus: $toggleFocused,
            togglePanel: { navigation.togglePanel($0) })
        }
        .sideSwipes(reservesBackEdge: true) { direction, _ in
          guard navigation.panel == nil, direction == .towardLeading else { return }
          navigation.advancePanel(in: panels)
        }
        // The stack owns one destination, independent of which panel it displays.
        .navigationDestination(
          isPresented: Binding(
            get: { navigation.panel != nil },
            set: { if !$0 { closePanel() } })
        ) { panelPage }
    }
  }

  @ViewBuilder private var panelPage: some View {
    if let kind = navigation.panel, let owner = client.store.existing(navigation.owner) {
      PanelPage(client: client, navigation: $navigation, owner: owner, kind: kind, close: closePanel)
        .environment(\.panelCoversSession, true)
        .environment(\.selectedSessionID, navigation.detailSession)
        .environment(\.viewerNavigation, viewerNavigation)
    }
  }

  private func closePanel() {
    guard let kind = navigation.panel else { return }
    if kind == .terminal { terminalPanelClosed(client, owner: client.store.existing(navigation.owner), l: l) }
    if navigation.panelDetail {
      navigation.closeDetail()
    } else {
      navigation.togglePanel(kind)
      if kind == .report { toggleFocused = .report } else { menuFocused = true }
    }
  }
}

private struct PanelPage: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let owner: PaneOwner
  let kind: PanelKind
  let close: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let panels = availablePanels(client, navigation: navigation)
    PanelContent(client: client, kind: kind, owner: owner, pageChange: kind)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .contentShape(Rectangle())
      .safeAreaInset(edge: .top, spacing: 0) { ConnectionBanner(client: client) }
      .navigationTitle(Text(verbatim: l.shared(kind.nameKey)))
      .navigationBarTitleDisplayModeInline()
      .sideSwipes(reservesBackEdge: true) { direction, _ in
        switch direction {
        case .towardLeading:
          navigation.advancePanel(in: panels)
        case .towardTrailing: close()
        }
      }
      .modifier(FilesViewerHost(client: client, owner: kind == .files ? owner : nil))
      .onChange(of: kind) { postLayoutChanged() }
  }
}

private struct TabletDetail<Sidebar: View, Archive: View>: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let layout: PanelColumns.Layout
  let questions: PendingQuestions?
  @ViewBuilder let sidebar: () -> Sidebar
  @ViewBuilder let archive: (NavigationState.ArchiveTarget) -> Archive
  @Environment(\.localizer) private var l

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var measuredWidth: CGFloat = 0
  @Environment(\.homeSidebar) private var homeSidebar
  @State private var panelSwipe = 0
  /// The panel its own button hid, until VoiceOver focus moves to the button that shows it again.
  @State private var hiddenByButton: PanelKind?
  @AccessibilityFocusState private var menuFocused: Bool
  @AccessibilityFocusState private var toggleFocused: PanelKind?

  private var panel: PanelKind? {
    questions == nil && client.store.existing(navigation.owner) != nil ? navigation.panel : nil
  }

  var body: some View {
    let hasPanel = navigation.archive == nil && !navigation.panelDetail && panel != nil
    // The native split must own both sides of the divider, including touches just inside the panel.
    let inDetail = navigation.archive == nil && panel != nil && (navigation.panelDetail || layout == .covering)
    HomeSplitView(layout: layout, scrollingPanel: panel != .terminal, panelInDetail: inDetail) {
      sidebar()
    } detail: { widthWithoutPanel in
      if let target = navigation.archive {
        archive(target)
      } else {
        // Keep the live terminal attached and preserve its scrollback while the panel is open.
        ZStack {
          if !navigation.panelDetail {
            session(hasPanel: hasPanel, widthWithoutPanel: widthWithoutPanel).withholdsPageBackground(inDetail)
          }
          if inDetail { auxiliary.transition(.move(edge: .trailing)) }
        }
      }
    } panel: {
      hasPanel && !inDetail ? auxiliary : nil
    } cover: {
      questions.flatMap { questions in
        client.store.sessions[questions.session].map { session in
          QuestionsPanel(client: client, session: session, questions: questions)
            .id(questions.id)
        }
      }
    }
    .modifier(FilesViewerHost(client: client, owner: panel == .files ? navigation.owner : nil))
    .environment(\.panelCoversSession, inDetail)
    .onChange(of: questions != nil) {
      if navigation.panel == nil { postLayoutChanged() }
    }
    .onChange(of: panel) { _, shown in
      if shown != nil { hiddenByButton = nil }
      postLayoutChanged()
    }
  }

  private func session(hasPanel: Bool, widthWithoutPanel: CGFloat) -> some View {
    // During panel dismissal the measured session still has its old width. Choose the
    // focus target using the space the session will have after the panel leaves.
    let covered = questions != nil || (hasPanel && layout == .covering)
    let compactBar = hasPanel || widthWithoutPanel < 540
    let title = covered ? (panel.map { l.shared($0.nameKey) } ?? "") : sessionTitle
    return SessionArea(client: client, navigation: $navigation, reachable: !covered)
      .opacity(questions == nil ? 1 : 0)
      .accessibilityHidden(covered)
      .allowsHitTesting(!covered)
      .contentShape(Rectangle())
      .sideSwipes(onSwipe: swipe)
      .navigationBarTitleDisplayModeInline()
      .navigationTitle(Text(verbatim: title))
      .onGeometryChange(for: CGFloat.self) {
        $0.size.width
      } action: {
        measuredWidth = $0
      }

      .toolbar {
        if !covered {
          // Keep the heading and tools in one coordinate space. The split bar can move a
          // leading item independently of its trailing items as a presentation dismisses.
          let row = ToolbarItem(placement: .principal) {
            HStack(spacing: 8) {
              sessionHeading.frame(maxWidth: .infinity, alignment: .leading)
              SessionCapsule(
                controls: controls, toggleFocus: $toggleFocused,
                awaitsFocus: $hiddenByButton, staysFolded: compactBar && !hasPanel, expansion: compactBar ? 0 : 1
              )
              .fixedSize()
              .animation(PanelColumns.animation(reduceMotion: reduceMotion), value: compactBar)
            }
            .frame(minWidth: 0, idealWidth: measuredWidth > 0 ? measuredWidth : nil, maxWidth: .infinity)
          }
          if #available(iOS 26, macOS 26, *) {
            row.sharedBackgroundVisibility(.hidden)
          } else {
            row
          }
        }
      }
  }

  private var sessionHeading: some View {
    HStack(spacing: 6) {
      if let id = navigation.detailSession, let session = client.store.sessions[id] {
        let status = client.store.statuses.shown(session)
        if status != .starting && status != .switching && status != .reconnecting {
          StatusGlyph(status).accessibilityElement().accessibilityLabel(l.shared(status.labelKey))
            .accessibilityAddTraits(.isImage)
        }
      }
      SidebarText(sessionTitle).font(.headline).accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("session-heading")
    }
  }

  @ViewBuilder private var auxiliary: some View {
    if let panel, let owner = client.store.existing(navigation.owner) {
      PanelContent(client: client, kind: panel, owner: owner, pageChange: panelSwipe)
        .id(owner)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The clip that keeps a sliding page inside the panel also keeps its background from under the bar.
        .continuesPageBackground()
        .background(.background)
        .contentShape(Rectangle())
        .sideSwipes(onSwipe: swipe)
        .navigationBarTitleDisplayModeInline()
        .navigationTitle(Text(verbatim: l.shared(panel.nameKey)))
        .toolbar {
          ToolbarItem(placement: .topBarLeadingCompat) {
            Button(l.shared(panel.hideKey), systemImage: "sidebar.trailing") {
              hiddenByButton = navigation.panelDetail ? nil : panel
              toggle(panel)
            }
            .labelStyle(.iconOnly)
            .tint(.systemBarButton)
          }
        }
    }
  }

  private var controls: TopBarContent {
    TopBarContent(
      client: client, navigation: navigation, offered: availablePanels(client, navigation: navigation).offered,
      content: .session, menuFocus: $menuFocused, activePanel: panel, togglePanel: toggle)
  }

  private func swipe(_ direction: SwipeDirection, fromEdge: Bool) {
    if direction == .towardTrailing, fromEdge, let homeSidebar {
      if homeSidebar.binding.wrappedValue == .detailOnly {
        withAnimation(PanelColumns.animation(reduceMotion: reduceMotion)) { homeSidebar.binding.wrappedValue = .all }
      }
      return
    }
    guard questions == nil else { return }
    if direction == .towardTrailing {
      if let panel { toggle(panel) }
    } else {
      guard panel != nil || fromEdge else { return }
      if panel != nil { panelSwipe += 1 }
      navigation.advancePanel(in: availablePanels(client, navigation: navigation))
    }
  }

  private var sessionTitle: String {
    navigation.detailSession.flatMap { client.store.sessions[$0] }.map(SessionFormat.title) ?? client.name
  }

  private func toggle(_ kind: PanelKind) {
    if kind == .terminal && navigation.panel == kind {
      terminalPanelClosed(client, owner: client.store.existing(navigation.owner), l: l)
    }
    navigation.togglePanel(kind)
  }
}

/// What the listing of the selected project session's pages follows: the session, and each snapshot.
private struct ReportListing: Hashable {
  var session: String?
  var snapshots: Int
}

/// A project offers Report while its selected session has pages or listing them failed.
@MainActor
private func availablePanels(_ client: DeviceClient, navigation: NavigationState) -> PanelAvailability {
  let store = client.store
  let owner = store.existing(navigation.owner)
  var projectReport = false
  if case .project(let project) = owner, let id = navigation.detailSession,
    store.sessions[id]?.projectId == project
  {
    projectReport = client.reports.offers(id)
  }
  return store.panels(for: owner, projectReport: projectReport)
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

private struct TopBarContent: ToolbarContent {
  let client: DeviceClient
  var navigation: NavigationState
  var offered: [PanelKind]
  enum Destination { case session, panel }
  let content: Destination
  let menuFocus: AccessibilityFocusState<Bool>.Binding
  var reportFocus: AccessibilityFocusState<PanelKind?>.Binding? = nil
  var activePanel: PanelKind? = nil
  var togglePanel: (PanelKind) -> Void
  @Environment(\.localizer) private var l

  var body: some ToolbarContent {
    if let id = navigation.detailSession, let session = client.store.sessions[id] {
      let status = client.store.statuses.shown(session)
      let showStatus = status != .starting && status != .switching && status != .reconnecting
      let glyph = StatusGlyph(status)
        .accessibilityElement()
        .accessibilityLabel(l.shared(status.labelKey))
        .accessibilityAddTraits(.isImage)
      if showStatus {
        let indicator = ToolbarItem(placement: .topBarLeadingCompat) { glyph }
        if #available(iOS 26, macOS 26, *) {
          indicator.sharedBackgroundVisibility(.hidden)
        } else {
          indicator
        }
      }
    }
    ToolbarItemGroup(placement: .topBarTrailingCompat) { actions }
  }

  @ViewBuilder func sizeButton(side: CGFloat? = nil) -> some View {
    if content != .panel, let id = navigation.detailSession, let session = client.store.sessions[id],
      session.switchingAccount != true, session.holderLink != .pending,
      session.status != .archived, session.status != .interrupted, session.status != .starting
    {
      TerminalSizeButton(stream: DeviceTerminals.of(client).stream(id), buttonSide: side)
    }
  }

  var foldingPanels: [PanelKind] { offered.filter { $0 != .report } }

  private var reportCount: Int {
    navigation.detailSession.map { client.reports.unseenCount(for: $0) } ?? 0
  }

  @ViewBuilder func reportButton(side: CGFloat? = nil, focus: AccessibilityFocusState<PanelKind?>.Binding?) -> some View
  {
    if offered.contains(.report) {
      PanelToggles(
        offered: [.report], activePanel: activePanel, toggle: togglePanel, reportCount: reportCount,
        buttonSide: side, focus: focus)
    }
  }

  @ViewBuilder private var actions: some View {
    sizeButton()
    reportButton(focus: reportFocus)
    PanelMenu(offered: foldingPanels, activePanel: activePanel, open: togglePanel)
      .accessibilityFocused(menuFocus)
  }
}

/// Keep one toolbar item throughout the split transition. The trailing slot stays in place
/// while the other panel slots fold into it, carrying the size button with the leading edge.
private struct SessionCapsule: View, Animatable {
  let controls: TopBarContent
  let toggleFocus: AccessibilityFocusState<PanelKind?>.Binding
  /// The panel whose button takes VoiceOver focus once it has unfolded.
  @Binding var awaitsFocus: PanelKind?
  let staysFolded: Bool
  nonisolated var expansion: CGFloat

  nonisolated var animatableData: CGFloat {
    get { expansion }
    set { expansion = newValue }
  }

  var body: some View {
    let progress = min(1, max(0, expansion))
    let showMenu = progress < 0.5
    HStack(spacing: 8 + 6 * progress) {
      controls.sizeButton(side: touchTargetSide)
      controls.reportButton(side: touchTargetSide, focus: toggleFocus)
      let folding = controls.foldingPanels
      if !folding.isEmpty {
        let gap: CGFloat = 14
        let travel = CGFloat(folding.count - 1) * (touchTargetSide + gap)
        let width = touchTargetSide + travel * progress
        ZStack(alignment: .trailing) {
          HStack(spacing: gap) {
            PanelToggles(
              offered: folding, activePanel: nil, toggle: controls.togglePanel, buttonSide: touchTargetSide,
              focus: toggleFocus)
          }
          .fixedSize()
          .scaleEffect(width / (touchTargetSide + travel))
          .frame(width: width)
          .opacity(max(0, 2 * progress - 1))
          .allowsHitTesting(!showMenu)
          .accessibilityHidden(showMenu)
          PanelMenu(
            offered: folding, activePanel: controls.activePanel, open: controls.togglePanel, inCapsule: true
          )
          .frame(width: touchTargetSide, height: touchTargetSide)
          .overlay { LucideIcon.ellipsisVertical.actionIcon().allowsHitTesting(false).accessibilityHidden(true) }
          .accessibilityFocused(controls.menuFocus)
          .opacity(max(0, 1 - 2 * progress))
          .allowsHitTesting(showMenu)
          .accessibilityHidden(!showMenu)
        }
      }
    }
    .buttonStyle(.plain)
    // Keep the glass outside the menu’s presentation source so dismissal cannot clip the size button.
    .background { Color.clear.homeToolbarCapsule() }
    .modifier(
      PanelFocusHandoff(
        hidden: $awaitsFocus, togglesShown: !showMenu || awaitsFocus == .report, focus: toggleFocus,
        menu: staysFolded ? { controls.menuFocus.wrappedValue = true } : nil))
  }
}

/// Its content no wider than `maxWidth`, its ideal width included: the bar drops a title item whose ideal width does
/// not fit between its buttons, so a long title (which `frame(maxWidth:)` caps only once laid out) took the status
/// glyph with it. Cap the ideal width so the glyph keeps its place.
struct CappedWidth: Layout {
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

private struct SessionArea: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let reachable: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    Group {
      if let id = navigation.detailSession, let session = client.store.sessions[id] {
        SessionContent(client: client, session: session, reachable: reachable, navigation: $navigation)
      } else if let reason = NoAgentState.reason(
        providers: client.store.providers, added: client.store.settings?.addedAgents,
        availability: client.store.agentAvailability)
      {
        NoAgentView(reason: reason, client: client)
      } else {
        EmptyStateView(
          lucide: .squareTerminal, title: Text(verbatim: l.app("session.none.title")),
          message: Text(verbatim: l.shared("terminal.empty.description"))
        )
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .safeAreaInset(edge: .top, spacing: 0) {
      ConnectionBanner(client: client)
    }
  }
}

extension View {
  /// Style the current destination without changing the appearance of presented controllers.
  @ViewBuilder func transparentNavigationBar() -> some View {
    #if os(iOS)
      if #available(iOS 26, *) {
        toolbarBackground(.hidden, for: .navigationBar)
          .scrollEdgeEffectStyle(.soft, for: .top)
      } else {
        toolbarBackground(.hidden, for: .navigationBar)
          .background { SystemBackTint().frame(width: 0, height: 0) }
      }
    #else
      self
    #endif
  }

  func navigationBarTitleDisplayModeInline() -> some View {
    #if canImport(UIKit)
      transparentNavigationBar().navigationBarTitleDisplayMode(.inline)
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
