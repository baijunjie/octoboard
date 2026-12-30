import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

#if os(iOS)
  /// Keep one glass view per capsule across modal tint changes. SwiftUI owns the
  /// controls above it, so menu and badge updates never replace the effect.
  @available(iOS 26, *)
  private struct SidebarGlass: UIViewRepresentable {
    func makeUIView(context: Context) -> UIVisualEffectView {
      let view = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
      view.cornerConfiguration = .capsule()
      view.tintAdjustmentMode = .normal
      view.isUserInteractionEnabled = false
      view.accessibilityElementsHidden = true
      return view
    }

    func updateUIView(_ view: UIVisualEffectView, context: Context) {}
  }
#endif

extension View {
  @ViewBuilder fileprivate func sessionsHeader(_ title: String) -> some View {
    #if os(iOS)
      if UIDevice.current.userInterfaceIdiom == .phone {
        // Keep the glass shadows above the list background at the shared edge.
        zIndex(1)
          .navigationTitle(Text(verbatim: title))
          .toolbar(.hidden, for: .navigationBar)
      } else {
        homeSidebarTitle(title)
      }
    #else
      homeSidebarTitle(title)
    #endif
  }
}

/// The Sessions tab root, shared by compact and wide windows.
struct SidebarView: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.clientSettings) private var clientSettings
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @Environment(\.scenePhase) private var scenePhase
  @State private var unbinding: ControlOutput.Session?
  @State private var deletingWorkspace: ControlOutput.Workspace?
  @State private var restoring: ControlOutput.Project?
  @State private var columnWidth: CGFloat = 0
  @Environment(\.homeSidebar) private var homeSidebar
  @State private var processes = ProcessCountsModel()

  private static let headerInset: CGFloat = 8
  private static let headerGap: CGFloat = 8
  static let switcherInset: CGFloat = 8

  @ViewBuilder private var headerBackground: some View {
    #if os(iOS)
      if #available(iOS 26, *), usesHomeColumns {
        SidebarGlass().allowsHitTesting(false).accessibilityHidden(true)
      } else {
        Color.clear.homeToolbarCapsule()
      }
    #else
      Color.clear.homeToolbarCapsule()
    #endif
  }

  var body: some View {
    let store = client.store
    let workspace = navigation.workspaceID.flatMap { store.workspaces[$0] }
    let count = processes.counts.map { ProcessOverview(counts: $0, store: store).total } ?? 0
    VStack(spacing: 0) {
      HStack(spacing: 0) {
        WorkspaceSwitcher(client: client, navigation: $navigation, width: columnWidth, showsProcesses: count > 0)
          .background { headerBackground }
        Spacer(minLength: Self.headerGap)
        if count > 0 {
          processesButton(count: count)
            .background { headerBackground }
            .padding(.trailing, workspace == nil ? 0 : Self.headerGap)
        }
        if let workspace {
          workspaceActions(workspace)
            .fixedSize()
            .background { headerBackground }
        }
      }
      .buttonStyle(.plain)
      .padding(.horizontal, Self.headerInset)
      .sessionsHeader(l.app("home.sessions"))
      if let workspace {
        list(
          store.content(workspace: workspace.id, order: clientSettings?.settings.sessionOrder ?? .standard),
          workspace: workspace.id)
      } else {
        EmptyStateView(
          lucide: .layoutDashboard, iconSize: 60, title: Text(verbatim: l.app("workspace.none.title")),
          message: Text(verbatim: l.shared("welcome.description"))
        )
        .frame(maxHeight: .infinity)
      }
    }
    .background {
      #if os(iOS)
        if usesHomeColumns {
          Color.sidebarPage.ignoresSafeArea(.container)
        } else if UIDevice.current.userInterfaceIdiom == .phone {
          Color.groupedPage.ignoresSafeArea()
        } else {
          Rectangle().fill(.background)
        }
      #else
        Rectangle().fill(.background)
      #endif
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      columnWidth = $0
    }
    // Unbound or gone meanwhile, whether or not its row is there: the question does not come back if it is bound again.
    .onChange(
      of: unbinding.map { SessionRules.unbindableOwner(of: $0.id, in: store.sessions) == nil } ?? false
    ) { _, gone in
      if gone { unbinding = nil }
    }
    .confirmingWorkspaceDeletion($deletingWorkspace, client: client, navigation: $navigation)
    .task(id: scenePhase) {
      guard scenePhase == .active else { return }
      await processes.run(client, pace: ProcessCountsModel.background)
    }
  }

  static func workspaceNameWidth(width: CGFloat, othersWaiting: Bool, showsProcesses: Bool) -> CGFloat {
    let actions = touchTargetSide * 2 + (showsProcesses ? touchTargetSide + headerGap : 0)
    let switcherIcons: CGFloat = 28 + 16 + 2 * 8 + (othersWaiting ? 7 + 8 : 0)
    return max(0, width - 2 * headerInset - headerGap - actions - 2 * switcherInset - switcherIcons)
  }

  private func processesButton(count: Int) -> some View {
    Button {
      sheets?.present(
        ActivityDialogs.processes(
          client: client, navigation: $navigation, counts: processes.counts))
    } label: {
      LucideIcon.squareActivity.actionIcon()
        .frame(width: 34, height: 36)
        .overlay(alignment: .topTrailing) {
          ToolbarCountBadge(count: count)
        }
        .drawingGroup()
        .frame(width: touchTargetSide, height: touchTargetSide)
        .contentShape(Rectangle())
    }
    .accessibilityLabel(l.shared("panel.processes.name"))
    .accessibilityValue(l.shared("rail.processes", count))
  }

  private func workspaceActions(_ workspace: ControlOutput.Workspace) -> some View {
    let side = touchTargetSide
    return HStack(spacing: 0) {
      Button {
        sheets?.present(
          SessionDialogs.newSession(
            client: client, navigation: $navigation, workspace: workspace.id, project: nil, owner: nil))
      } label: {
        LucideIcon.plus.actionIcon()
          .frame(width: side, height: side)
          .contentShape(Rectangle())
      }
      .accessibilityLabel(l.shared("sidebar.hubSessions.new"))
      Menu {
        WorkspaceMenu(client: client, workspace: workspace, navigation: $navigation, deleting: $deletingWorkspace)
      } label: {
        LucideIcon.ellipsisVertical.actionIcon()
          .frame(width: side, height: side)
          .contentShape(Rectangle())
      }
      .frame(width: side)
      .accessibilityLabel(l.shared("sidebar.workspace.actions", l.isolated(workspace.name)))
    }
  }

  @ViewBuilder
  private func sidebarSection<Rows: View>(
    @ViewBuilder content: () -> Rows, header: () -> Text
  ) -> some View {
    if usesHomeColumns {
      Section {
        Group(subviews: content()) { rows in
          ForEach(rows) { row in
            let shape = sidebarGroupShape(first: row.id == rows.first?.id, last: row.id == rows.last?.id)
            row.listRowBackground(row.containerValues.sidebarBackground.clipShape(shape))
              .id(row.containerValues.sidebarSessionID.map(AnyHashable.init) ?? AnyHashable(row.id))
          }
        }
      } header: {
        header()
      }
    } else {
      Section(content: content, header: header)
    }
  }

  private func list(_ content: WorkspaceContent, workspace: String) -> some View {
    let noAgents = NoAgentState.reason(
      providers: client.store.providers, added: client.store.settings?.addedAgents,
      availability: client.store.agentAvailability)
    let visible = usesHomeColumns ? homeSidebar?.binding.wrappedValue != .detailOnly : !navigation.showsDetail
    let reveal = visible ? navigation.notificationReveal : nil
    return ScrollViewReader { proxy in
      List {
        sidebarSection {
          if content.hubSessions.isEmpty {
            emptySessions(
              "sidebar.hubSessions.empty", action: "sidebar.hubSessions.new", canOpen: noAgents == nil
            ) {
              openSession(workspace: workspace, project: nil)
            }
            .sidebarRow()
          }
          ForEach(content.hubSessions) { row in
            sessionRow(row)
              .listRowSeparator(.automatic)
          }
        } header: {
          Text(verbatim: l.shared("sidebar.hubSessions.headingWithCount", l.number(content.hubSessions.count)))
        }
        sidebarSection {
          if content.projects.isEmpty {
            Text(verbatim: l.shared("sidebar.noProjects")).foregroundStyle(.secondary)
              .listRowSeparator(.hidden)
              .sidebarRow()
          }
          ForEach(content.projects) { entry in
            let collapsed = navigation.isCollapsed(entry)
            SidebarProjectRow(
              entry: entry, collapsed: collapsed, client: client, navigation: $navigation,
              restoring: $restoring, canOpen: noAgents == nil,
              newSession: { openSession(workspace: entry.project.workspaceId, project: entry.id) },
              toggle: {
                withAnimation(reduceMotion ? nil : .snappy) { navigation.setCollapsed(!collapsed, entry) }
              }
            )
            .listRowSeparator(.hidden)
            .sidebarRow(separator: .project(isFirst: entry.id == content.projects.first?.id))
            if !collapsed {
              if entry.rows.isEmpty {
                emptySessions(
                  "sidebar.noSessions", action: "sidebar.project.openSession", canOpen: noAgents == nil,
                  indent: SidebarProjectSeparator.sessionIndent
                ) {
                  openSession(workspace: entry.project.workspaceId, project: entry.id)
                }
                .listRowInsets(SidebarProjectSeparator.sessionInsets)
                .listRowSeparator(.hidden)
                .sidebarRow(separator: .session)
              }
              ForEach(Array(entry.rows.enumerated()), id: \.element.id) { index, row in
                let previousOwner = index > 0 ? entry.rows[index - 1].under : nil
                sessionRow(row, projectSeparator: .session(under: row.under, previousOwner: previousOwner))
                  .listRowSeparator(.hidden)
              }
            }
          }
        } header: {
          Text(verbatim: l.shared("sidebar.projects.headingWithCount", l.number(content.projects.count)))
        }
        .listSectionSeparator(.hidden)
        if content.hubSessions.isEmpty, content.projects.allSatisfy({ $0.rows.isEmpty }),
          let reason = noAgents
        {
          Section { NoAgentView(reason: reason, client: client) }
        }
      }
      .scrollEdgeFade()
      .listStyle(.sidebar)
      #if os(iOS)
        .scrollContentBackground(usesHomeColumns ? .hidden : .automatic)
      #endif
      .task(id: reveal) {
        guard let reveal, navigation.notificationReveal == reveal, let id = navigation.selectedSession else { return }
        proxy.scrollTo(id, anchor: .center)
        navigation.notificationReveal = nil
      }
      .onChange(of: navigation.workspaceID, initial: true) { _, _ in
        guard navigation.notificationReveal == nil, let id = navigation.selectedSession else { return }
        proxy.scrollTo(id)
      }
    }
  }

  private func emptySessions(
    _ key: String, action: String, canOpen: Bool, indent: CGFloat = 0, open: @escaping () -> Void
  ) -> some View {
    Button(action: open) {
      HStack(spacing: 8) {
        Image(lucide: .messageSquarePlus).resizable()
          .frame(width: StatusGlyph.regularSize, height: StatusGlyph.regularSize)
          .accessibilityHidden(true)
        Text(verbatim: l.shared(key))
        Spacer(minLength: 0)
      }
      .foregroundStyle(.secondary)
      .padding(.leading, indent)
      .contentShape(Rectangle().inset(by: -16))
    }
    .buttonStyle(RowTapStyle())
    .disabled(!canOpen)
    .accessibilityAction { if canOpen { open() } }
    .accessibilityHint(l.shared(action))
  }

  private func openSession(workspace: String, project: String?) {
    sheets?.present(
      SessionDialogs.newSession(
        client: client, navigation: $navigation, workspace: workspace, project: project, owner: nil))
  }

  private func sessionRow(_ row: NestedSession, projectSeparator: SidebarProjectSeparator? = nil) -> some View {
    let session = row.session
    let store = client.store
    let name = l.isolated(SessionFormat.title(session))
    let owner = session.boundTo.flatMap { store.sessions[$0] }
    let selected = navigation.selectedSession == row.id
    let shortcut = SessionMenuModel.Removal.shortcut(session: session, sessions: store.sessions.values)
    let fullSwipe =
      shortcut?.allowsFullSwipe(session: session, sessions: store.sessions.values, holds: SessionHolds.of(client))
      == true
    let removal = shortcut.map { removalButton($0, session: session, name: name, fullSwipe: fullSwipe) }
    return SessionRow(
      session: session, status: store.statuses.shown(session), nested: row.under != nil, owner: owner,
      selected: selected, store: store
    ) {
      SessionSelection.select(session, client: client, navigation: $navigation, localizer: l)
    }
    .swipeActions(edge: .leading, allowsFullSwipe: fullSwipe) { removal }
    .swipeActions(edge: .trailing, allowsFullSwipe: fullSwipe) { removal }
    .confirmingUnbind($unbinding, session: session, client: client)
    .scrollsSideways()
    .containerValue(\.sidebarSessionID, row.id)
    .id(row.id)
    .contextMenu {
      SessionMenu(client: client, session: row.session, navigation: $navigation, unbinding: $unbinding)
    }
    .padding(.leading, projectSeparator == nil ? 0 : SidebarProjectSeparator.sessionIndent)
    .listRowInsets(SidebarProjectSeparator.sessionInsets)
    .sidebarRow(separator: projectSeparator ?? .none, selected: selected)
  }

  private func removalButton(
    _ action: SessionMenuModel.Removal, session: ControlOutput.Session, name: String, fullSwipe: Bool
  )
    -> some View
  {
    removalSwipeButton(
      l.shared(action.titleKey), symbol: action.symbol, accessibilityLabel: l.shared(action.accessibilityKey, name),
      removesImmediately: action == .delete && fullSwipe
    ) {
      let sessions = client.store.sessions
      guard let current = sessions[session.id],
        SessionMenuModel.Removal.shortcut(session: current, sessions: sessions.values) == action
      else { return }
      action.perform(on: session.id, client: client, sheets: sheets, localizer: l)
    }
    .disabled(ConfirmedActions.of(client).isRunning(.deleteSession(session.id)))
  }
}

enum SidebarProjectSeparator: Equatable {
  case none
  case project
  case session
  case siblings

  static let sessionIndent: CGFloat = 16
  static let sessionInsets = EdgeInsets(
    top: 0, leading: SidebarProjectRow.horizontalInset, bottom: 0, trailing: SidebarProjectRow.horizontalInset)

  // A sidebar overlay starts inside the row insets. The compact background spans the entire cell.
  var sidebarLeadingInset: CGFloat? {
    leadingInset.map { $0 - SidebarProjectRow.horizontalInset }
  }

  var leadingInset: CGFloat? {
    switch self {
    case .none: nil
    case .project: SidebarProjectRow.horizontalInset
    case .session, .siblings: SidebarProjectRow.horizontalInset + Self.sessionIndent
    }
  }

  static func session(under owner: String?, previousOwner: String?) -> Self {
    owner != nil && owner == previousOwner ? .siblings : .session
  }

  static func project(isFirst: Bool) -> Self { isFirst ? .none : .project }
}

extension View {
  func sidebarRow(separator: SidebarProjectSeparator = .none, selected: Bool = false) -> some View {
    modifier(SidebarRowHighlight(separator: separator, selected: selected))
  }
}

extension EnvironmentValues {
  @Entry var sidebarPress: Binding<Bool> = .constant(false)
}

private extension ContainerValues {
  @Entry var sidebarSessionID: String?
  @Entry var sidebarBackground = SidebarRowBackground(selected: false, pressed: false)
}

private struct SidebarRowHighlight: ViewModifier {
  let separator: SidebarProjectSeparator
  let selected: Bool
  @State private var pressed = false
  @Environment(\.usesHomeColumns) private var usesHomeColumns

  func body(content: Content) -> some View {
    let row = content.environment(\.sidebarPress, $pressed)
    let background = SidebarRowBackground(selected: selected, pressed: pressed)
    if usesHomeColumns {
      // Fill the native row height so the line sits on the cell boundary, outside the label.
      row.frame(maxHeight: .infinity)
        .containerValue(\.sidebarBackground, background)
        .overlay(alignment: .top) {
          SidebarRowDivider(separator: separator, insideRowInsets: true)
        }
    } else {
      row.listRowBackground(
        background.overlay(alignment: .top) {
          SidebarRowDivider(separator: separator, insideRowInsets: false)
        })
    }
  }
}

private struct SidebarRowDivider: View {
  let separator: SidebarProjectSeparator
  let insideRowInsets: Bool
  @Environment(\.displayScale) private var displayScale
  private(set) var columns = SidebarIconColumns()

  private var trailingInset: CGFloat {
    guard insideRowInsets else { return SidebarProjectRow.horizontalInset }
    return separator == .project ? columns.menuOverhang : 0
  }

  var body: some View {
    if let leadingInset = insideRowInsets ? separator.sidebarLeadingInset : separator.leadingInset {
      HStack(spacing: SessionRow.spacing) {
        if separator == .siblings {
          SessionRow.turnArrow.hidden().frame(height: 0)
        }
        VStack { Divider() }
      }
      // Keep the hairline inside the cell even when its top falls between display pixels.
      .padding(
        .top, 1 / displayScale - (insideRowInsets && separator == .project ? SidebarProjectRow.verticalInset : 0)
      )
      .padding(.leading, leadingInset)
      .padding(.trailing, trailingInset)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
  }
}

private struct SidebarRowBackground: View {
  let selected: Bool
  let pressed: Bool
  @Environment(\.usesHomeColumns) private var usesHomeColumns

  var body: some View {
    (usesHomeColumns ? Color.sidebarCard : .sidebarGroup)
      .overlay {
        if selected {
          Color.accentColor.opacity(0.15)
        }
      }
      .overlay {
        Color.primary.opacity(pressed ? 0.13 : 0)
          .animation(pressed ? nil : .easeOut(duration: 0.15), value: pressed)
      }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }
}

private func sidebarGroupShape(first: Bool, last: Bool) -> UnevenRoundedRectangle {
  let radius: CGFloat = if #available(iOS 26, *) { 26 } else { 10 }
  return UnevenRoundedRectangle(
    topLeadingRadius: first ? radius : 0, bottomLeadingRadius: last ? radius : 0,
    bottomTrailingRadius: last ? radius : 0, topTrailingRadius: first ? radius : 0
  )
}

private extension Color {
  static var sidebarGroup: Color {
    #if canImport(UIKit)
      Color(uiColor: .secondarySystemGroupedBackground)
    #else
      Color(nsColor: .controlBackgroundColor)
    #endif
  }
}

/// The workspace switcher at the top of the sidebar ("In the iOS app" in `docs/product/workspace-switcher.md`).
private struct WorkspaceSwitcher: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let width: CGFloat
  let showsProcesses: Bool
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.self) private var environment

  private struct ShownWorkspaces: Equatable {
    struct Option: Equatable {
      let workspace: ControlOutput.Workspace
      let summary: WorkspaceMenuSummary
    }

    let options: [Option]
    let current: String?
    /// What the avatars are drawn with.
    let accent: Color.Resolved
    let displayScale: CGFloat
    let weight: LegibilityWeight?
    let language: String
  }

  var body: some View {
    let store = client.store
    let workspaces = store.orderedWorkspaces
    let current = navigation.workspaceID.flatMap { store.workspaces[$0] }
    let summaries = WorkspaceMenuSummary.byWorkspace(store.sessions.values, statuses: store.statuses)
    let othersWaiting = workspaces.contains { $0.id != current?.id && summaries[$0.id]?.waiting == true }
    let nameWidth = SidebarView.workspaceNameWidth(
      width: width, othersWaiting: othersWaiting, showsProcesses: showsProcesses)
    let shown = ShownWorkspaces(
      options: workspaces.map { .init(workspace: $0, summary: summaries[$0.id] ?? WorkspaceMenuSummary()) },
      current: navigation.workspaceID, accent: Color.accentColor.resolve(in: environment),
      displayScale: environment.displayScale, weight: environment.legibilityWeight, language: l.language)
    Menu {
      SteadyMenuItems(shown: shown, actions: self) { latest in
        ForEach(shown.options, id: \.workspace.id) { option in
          Toggle(
            isOn: Binding(
              get: { shown.current == option.workspace.id },
              set: { if $0 { latest.value.showWorkspace(option.workspace.id) } })
          ) {
            Label {
              Text(verbatim: option.summary.title(option.workspace.name, l))
            } icon: {
              avatarImage(option.workspace)
            }
            if option.summary.waiting { Text(verbatim: l.shared(ShownStatus.waitingUser.labelKey)) }
          }
          .toggleStyle(.automatic)
          // UIKit's default accessibility label for a menu action omits its subtitle.
          .accessibilityLabel(l.phrases([option.workspace.name, option.summary.accessibilitySummary(l)]))
          .menuActionDismissBehavior(.enabled)
        }
        Divider()
        Button {
          latest.value.newWorkspace()
        } label: {
          Label(l.shared("rail.newWorkspace"), lucide: .plus)
        }
      }
    } label: {
      HStack(spacing: 8) {
        WorkspaceAvatar(workspace: current, badge: current.flatMap { summaries[$0.id]?.badge })
        if nameWidth > 0 {
          CappedWidth(maxWidth: nameWidth) {
            Text(verbatim: current?.name ?? "").font(.headline).lineLimit(1)
          }
        }
        PickerIndicator()
        if othersWaiting {
          Circle().fill(SemanticForeground.warningMark.color).frame(width: 7, height: 7)
        }
      }
      .padding(.horizontal, SidebarView.switcherInset)
      .frame(minHeight: touchTargetSide)
      .contentShape(Rectangle())
      .touchTarget()
    }
    .menuOrder(.fixed)
    .foregroundStyle(.primary)
    .accessibilityLabel(l.app("workspace.switch"))
    // The dot is told with the shown workspace's name, so VoiceOver hears what a glance at it says.
    .accessibilityValue(
      l.phrases([current?.name, othersWaiting ? l.app("workspace.switch.othersWaiting") : nil].compactMap { $0 }))
  }

  private func showWorkspace(_ id: String) { navigation.showWorkspace(id, sessions: client.store.sessions) }

  private func newWorkspace() {
    sheets?.present(WorkspaceDialogs.newWorkspace(client: client, navigation: $navigation))
  }

  private func avatarImage(_ workspace: ControlOutput.Workspace) -> Image {
    // ImageRenderer creates a separate view tree. Inherit the switcher's accent and appearance: with the environment
    // inside the menu, the tile has no colour.
    let renderer = ImageRenderer(
      content: WorkspaceAvatar(workspace: workspace, badge: nil)
        .dynamicTypeSize(.large)
        .environment(\.self, environment))
    let displayScale = environment.displayScale
    renderer.scale = displayScale
    guard let image = renderer.cgImage else { return Image(lucide: .squareUserRound) }
    #if canImport(UIKit)
      return Image(
        uiImage: UIImage(cgImage: image, scale: displayScale, orientation: .up)
          .withRenderingMode(.alwaysOriginal))
    #else
      return Image(decorative: image, scale: displayScale).renderingMode(.original)
    #endif
  }
}

/// The menu shows the count and waiting status together. The closed avatar still shows just one badge.
struct WorkspaceMenuSummary: Equatable {
  var count = 0
  var waiting = false

  static func byWorkspace<S: Sequence>(_ sessions: S, statuses: SessionStatuses) -> [String: Self]
  where S.Element == ControlOutput.Session {
    var summaries: [String: Self] = [:]
    for session in sessions where session.status != .archived {
      var summary = summaries[session.workspaceId, default: Self()]
      summary.count += 1
      if !summary.waiting && session.status == .waitingUser {
        summary.waiting = statuses.shown(session) == .waitingUser
      }
      summaries[session.workspaceId] = summary
    }
    return summaries
  }

  var badge: WorkspaceBadge? {
    if waiting { return .waiting }
    return count > 0 ? .count(count) : nil
  }

  func title(_ name: String, _ l: Localizer) -> String {
    "\(l.isolated(name))\u{00A0}(\(l.countBadge(count)))"
  }

  func accessibilitySummary(_ l: Localizer) -> String {
    let count = l.countBadge(count)
    return waiting ? l.phrases([count, l.shared(ShownStatus.waitingUser.labelKey)]) : count
  }
}

struct ToolbarCountBadge: View {
  enum Tone: String { case success, warning }
  var tone: Tone = .success
  let count: Int
  @Environment(\.localizer) private var l

  var body: some View {
    Text(verbatim: l.countBadge(count))
      .font(.system(size: 10, weight: .bold).monospacedDigit())
      .foregroundStyle(Color("StatusGlyph/\(tone.rawValue)-foreground", bundle: .main))
      .lineLimit(1)
      .fixedSize()
      .padding(.horizontal, 4)
      .frame(minWidth: 16, minHeight: 16)
      .background(Color("StatusGlyph/\(tone.rawValue)", bundle: .main), in: Capsule())
      .overlay(Capsule().strokeBorder(Color.white, lineWidth: 1))
      .accessibilityHidden(true)
      .allowsHitTesting(false)
  }
}

/// The top-trailing mark uses solid colors so the avatar and capsule material don't show through.
struct WorkspaceAvatar: View {
  let workspace: ControlOutput.Workspace?
  var badge: WorkspaceBadge?

  var body: some View {
    WorkspaceTile(
      icon: workspace?.icon, name: workspace?.name ?? "", side: 28, radius: 7, font: .subheadline.weight(.semibold)
    )
    .overlay(alignment: .topTrailing) {
      if let badge {
        mark(badge)
          .offset(Self.corner)
          .accessibilityHidden(true)
      }
    }
    // Flatten the overlapping layers before the capsule applies its glass treatment.
    // Include the badge overhang in the drawing bounds without changing the layout.
    .padding(7)
    .drawingGroup()
    .padding(-7)
    .overlay(alignment: .topTrailing) {
      // The status glyph's own hand, which waves as it does and stands still under reduced motion. A flattened picture
      // cannot hold what Core Animation moves.
      if badge == .waiting {
        StatusGlyph(.waitingUser, small: true, tint: .black)
          .scaleEffect(0.75)
          .frame(width: 18, height: 18)
          .offset(Self.corner)
          .accessibilityHidden(true)
      }
    }
  }

  /// How far the badge reaches past the tile's corner. SwiftUI mirrors an offset in a right-to-left layout.
  private static let corner = CGSize(width: 6, height: -2)

  static func image(fromDataURL url: String?) -> Image? {
    guard let url, url.hasPrefix("data:image/"), let comma = url.firstIndex(of: ","),
      url[..<comma].hasSuffix(";base64"),
      let data = Data(base64Encoded: String(url[url.index(after: comma)...]))
    else { return nil }
    #if canImport(UIKit)
      guard let image = UIImage(data: data) else { return nil }
      return Image(uiImage: image).renderingMode(.original)
    #else
      guard let image = NSImage(data: data) else { return nil }
      return Image(nsImage: image).renderingMode(.original)
    #endif
  }

  @ViewBuilder private func mark(_ badge: WorkspaceBadge) -> some View {
    switch badge {
    case .waiting:
      Circle().fill(Color.orange).frame(width: 18, height: 18)
        .overlay(Capsule().strokeBorder(Color.white, lineWidth: 1.5))
    case .count(let count):
      ToolbarCountBadge(count: count)
    }
  }
}

/// A menu can use the trailing inset and part of a decorative column for its hit target.
struct SidebarIconColumns: DynamicProperty {
  @ScaledMetric(relativeTo: .body) private var scaledWidth: CGFloat = 22

  var width: CGFloat { max(22, scaledWidth) }
  var menuWidth: CGFloat { max(touchTargetSide, width) }
  var menuOverhang: CGFloat { (menuWidth - width) / 2 }
}

/// A session's row: its status glyph, its agent's mark, its title and its trailing marks. Selecting it shows the session.
struct SessionRow: View {
  var session: ControlOutput.Session
  var status: ShownStatus
  var nested: Bool
  var owner: ControlOutput.Session?
  var selected: Bool
  var store: DeviceStore
  var select: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private(set) var columns = SidebarIconColumns()

  nonisolated fileprivate static let spacing: CGFloat = 8

  fileprivate static var turnArrow: some View {
    LucideIcon.cornerDownRight.view(size: 14)
      .foregroundStyle(.tertiary)
      .flipsForRightToLeftLayoutDirection(true)
  }

  var body: some View {
    let title = SessionFormat.title(session)
    let colour = HubSessionPalette.rowColour(session, owner: owner)
    let binding = owner.map { l.shared("sidebar.session.boundTo", l.isolated(SessionFormat.title($0))) }
    let label = [title, store.provider(session.agent)?.label ?? session.agent, l.shared(status.labelKey), binding]
      .compactMap { $0 }.joined(separator: ", ")
    // The largest text sizes leave a title no room beside the marks, so those take a line of their own below it.
    let usage = SessionContextUsage(session.context)
    let stacked =
      dynamicTypeSize.isAccessibilitySize && (colour != nil || session.locked || session.pinned || usage != nil)
    let ringBesideTitle = !stacked && !session.locked && !session.pinned && usage != nil
    let layout =
      stacked
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
    layout {
      HStack(spacing: 0) {
        if nested {
          Self.turnArrow.padding(.trailing, Self.spacing).accessibilityHidden(true)
        }
        SessionMarks(session: session, status: status, store: store)
        Button(action: select) {
          HStack(spacing: Self.spacing) {
            SidebarText(title).font(.subheadline).foregroundStyle(.primary)
            Spacer(minLength: 4)
            if let colour, !stacked {
              SessionColourSwatch.Dot(colour)
                .frame(width: columns.width)
                .padding(.trailing, ringBesideTitle ? -columns.menuOverhang : 0)
            }
          }
          .frame(minHeight: touchTargetSide)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowTapStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(markStatus)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { select() }
      }

      HStack(spacing: 0) {
        if let colour, stacked {
          SessionColourSwatch.Dot(colour)
            .frame(width: columns.width)
            .allowsHitTesting(false)
        }
        if session.locked {
          LucideIcon.lock.view(size: 14)
            .frame(width: columns.width)
            .foregroundStyle(SemanticForeground.warningMark.color)
            .accessibilityHidden(true)
            .ignoresTaps()
        }
        if session.pinned {
          LucideIcon.pin.view(size: 14)
            .frame(width: columns.width)
            .foregroundStyle(SemanticForeground.muted.color)
            .accessibilityHidden(true)
            .ignoresTaps()
        }
        if let usage {
          SessionContextMark(session: session.id, usage: usage, hasRoomBefore: !ringBesideTitle)
        }
      }
      .padding(.bottom, stacked ? 4 : 0)
      .frame(maxWidth: stacked ? .infinity : nil, alignment: .trailing)
      .background {
        if stacked {
          // The rest of the marks' line still selects the session.
          Button(action: select) { Color.clear.contentShape(Rectangle()) }
            .buttonStyle(RowTapStyle())
            .accessibilityHidden(true)
        }
      }
    }
  }

  private var markStatus: String {
    l.phrases(
      [
        session.locked ? l.app("session.mark.locked") : nil,
        session.pinned ? l.app("session.mark.pinned") : nil,
      ].compactMap { $0 })
  }
}

/// An agent's mark, drawn from the brand assets for the built-in agents; an agent the app has no mark for shows the
/// first letter of the short name the daemon serves for it.
struct AgentMark: View {
  nonisolated static let defaultSize: CGFloat = 14

  var agent: String
  var provider: ControlOutput.ProviderInfo?
  var size: CGFloat = Self.defaultSize

  var body: some View {
    if Self.hasMark(agent) {
      Image("AgentMark/\(agent)", bundle: .main)
        .resizable()
        .scaledToFit()
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    } else {
      Text(verbatim: String((provider?.shortName ?? agent).prefix(1)).uppercased())
        .font(.system(size: size * 0.7, weight: .bold))
        .foregroundStyle(.secondary)
        .frame(width: size, height: size)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 3))
        .accessibilityHidden(true)
    }
  }

  static func hasMark(_ agent: String) -> Bool {
    #if canImport(UIKit)
      UIImage(named: "AgentMark/\(agent)") != nil
    #else
      false
    #endif
  }
}
