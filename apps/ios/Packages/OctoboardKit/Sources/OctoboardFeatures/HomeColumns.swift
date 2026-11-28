import SwiftUI

@MainActor
enum HomeColumns {
  static func isEnabled(for width: CGFloat) -> Bool {
    #if os(iOS)
      UIDevice.current.userInterfaceIdiom == .pad && width >= 680
    #else
      false
    #endif
  }
}

extension View {
  @ViewBuilder func homeToolbarCapsule() -> some View {
    if #available(iOS 26, macOS 26, *) {
      glassEffect(.regular, in: Capsule())
    } else {
      background(.regularMaterial, in: Capsule())
        .shadow(color: .black.opacity(0.1), radius: 5, y: 2)
    }
  }
}

extension EnvironmentValues {
  @Entry var usesHomeColumns = false
  @Entry var homeSidebar: HeldBinding<NavigationSplitViewVisibility>?
}

extension View {
  private var sidebarInset: CGFloat {
    if #available(iOS 26, macOS 26, *) { return 11 }
    return 0
  }

  func homeSidebarTitle(_ title: String) -> some View {
    navigationTitle(Text(verbatim: title))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        // Keep the navigation bar's name while replacing its centered title with one leading heading.
        ToolbarItem(placement: .principal) {
          Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
        }
        HomeTitleItem {
          // The inset sidebar extends past the toolbar's leading content margin on iPadOS 26.
          Text(verbatim: title)
            .foregroundStyle(.primary)
            .padding(.leading, sidebarInset)
        }
      }
  }
}

enum PanelColumns {
  static func animation(reduceMotion: Bool) -> Animation? {
    reduceMotion ? nil : .easeInOut(duration: 0.28)
  }

  static let minimumSession: CGFloat = 240
  static let minimumPanel: CGFloat = 220

  /// The panel's width where it is asked to be `preferred` and shares `available` with the session.
  static func panelWidth(_ preferred: CGFloat, available: CGFloat) -> CGFloat {
    max(minimumPanel, min(preferred, available - minimumSession))
  }
}

extension Color {
  /// The page of an iPad column's sidebar.
  static var sidebarPage: Color {
    #if canImport(UIKit)
      sidebar(.systemGroupedBackground, dark: .secondarySystemGroupedBackground)
    #else
      .groupedPage
    #endif
  }

  /// A group of rows on `sidebarPage`.
  static var sidebarCard: Color {
    #if canImport(UIKit)
      sidebar(.secondarySystemGroupedBackground, dark: .tertiarySystemGroupedBackground)
    #else
      .white
    #endif
  }

  #if canImport(UIKit)
    /// In dark the floating sidebar takes the next color up, at the raised level, since the raised page background all
    /// but equals the session's.
    private static func sidebar(_ color: UIColor, dark: UIColor) -> Color {
      guard #available(iOS 26, *) else { return Color(uiColor: color) }
      return Color(
        uiColor: UIColor { traits in
          guard traits.userInterfaceStyle == .dark else { return color.resolvedColor(with: traits) }
          return dark.resolvedColor(with: traits.modifyingTraits { $0.userInterfaceLevel = .elevated })
        })
    }
  #endif
}

/// Gives every tab's floating sidebar the same page in dark, in place of the glass that lets the page beside it through.
private struct SidebarSurface: ViewModifier {
  @Environment(\.colorScheme) private var scheme

  private var opaque: Bool {
    if #available(iOS 26, macOS 26, *) { return scheme == .dark }
    return false
  }

  func body(content: Content) -> some View {
    content
      .scrollContentBackground(opaque ? .hidden : .automatic)
      .background((opaque ? Color.sidebarPage : .clear).ignoresSafeArea())
  }
}

/// Whether a split has taken on the window's choice since it last came on screen. Until then the changes it reports are
/// UIKit laying it out from its default, or from the layout it had when it was last on screen.
@Observable @MainActor private final class SplitAppearance {
  @ObservationIgnored var followsWindow = false
  /// The choice the split had when it left the screen, while it is off screen. It would otherwise keep the changes made
  /// meanwhile and play them on its return, over the window's choice.
  var held: NavigationSplitViewVisibility?
}

/// The window's sidebar, as the splits of its tabs share it.
@Observable @MainActor final class HomeSidebars {
  /// As someone last chose it, in any tab, or nil until then.
  private var chosen: NavigationSplitViewVisibility?
  @ObservationIgnored var columnsActive = false
  @ObservationIgnored private var held: [HomeTab: HeldBinding<NavigationSplitViewVisibility>] = [:]

  nonisolated init() {}

  func sidebar(for tab: HomeTab, model: AppModel) -> HeldBinding<NavigationSplitViewVisibility> {
    if let sidebar = held[tab] { return sidebar }
    let sidebar = HeldBinding { [weak self] in self?.binding(for: tab, model: model) ?? .constant(.all) }
    held[tab] = sidebar
    return sidebar
  }

  // UIKit can reveal a retained split before SwiftUI updates the selected tab. All splits
  // read the window's choice, but only the current regular-width tab may change it.
  private func binding(for tab: HomeTab, model: AppModel) -> Binding<NavigationSplitViewVisibility> {
    Binding(
      get: { self.visibility(for: tab, model: model) },
      set: { value, transaction in
        guard self.columnsActive, model.homeTab == tab, value == .all || value == .detailOnly,
          value != self.visibility(for: tab, model: model)
        else { return }
        withTransaction(transaction) { self.chosen = value }
      })
  }

  // Until someone chooses, only a Devices sidebar with nothing to list is hidden, which centers its empty state in the
  // window. Settings has sections to list with or without a device.
  private func visibility(for tab: HomeTab, model: AppModel) -> NavigationSplitViewVisibility {
    chosen ?? (tab == .devices && model.hasNoDevices ? .detailOnly : .all)
  }
}

/// The sidebar and session share a native split. The optional panel owns its own navigation.
struct HomeSplitView<Sidebar: View, Detail: View, Panel: View>: View {
  @Environment(\.localizer) private var l
  @State private var preferredPanelWidth: CGFloat?
  /// The sidebar's width as laid out, which the system lets people drag past the one asked for.
  @State private var sidebarWidth: CGFloat?
  @State private var appearance = SplitAppearance()
  @Environment(\.homeSidebar) private var homeSidebar
  @Environment(\.displayScale) private var scale
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private let sidebar: Sidebar
  private let detail: () -> Detail
  private let panel: Panel?

  init(@ViewBuilder sidebar: () -> Sidebar, @ViewBuilder detail: @escaping () -> Detail)
  where Panel == EmptyView {
    self.sidebar = sidebar()
    self.detail = detail
    panel = nil
  }

  init(
    @ViewBuilder sidebar: () -> Sidebar, @ViewBuilder detail: @escaping () -> Detail,
    panel: () -> Panel?
  ) {
    self.sidebar = sidebar()
    self.detail = detail
    self.panel = panel()
  }

  private var visibility: Binding<NavigationSplitViewVisibility> { homeSidebar?.binding ?? .constant(.all) }

  /// The line between the session and the panel where the system has no resizable columns. From iOS 26 on nothing marks
  /// the edge at rest.
  private var hairline: CGFloat {
    if #available(iOS 26, macOS 26, *) { return 0 }
    return 1 / scale
  }

  // The split's shared glass can drift away from its icon as the panel resizes.
  // Keep the system toggle in the sidebar and give the reveal button its own glass.
  private var showsRevealButton: Bool {
    #if os(iOS)
      if #available(iOS 26, *) { return panel != nil && visibility.wrappedValue == .detailOnly }
    #endif
    return false
  }

  // The split reads the window's choice, but changes it only once it follows it.
  private var columns: Binding<NavigationSplitViewVisibility> {
    #if os(iOS)
      Binding(
        get: { appearance.held ?? visibility.wrappedValue },
        set: { value, transaction in
          guard appearance.followsWindow else { return }
          visibility.transaction(transaction).wrappedValue = value
        })
    #else
      visibility
    #endif
  }

  var body: some View {
    GeometryReader { geometry in
      let width = geometry.size.width
      let reserved: CGFloat = panel == nil ? 440 : 680
      let primary = max(260, min(370, width - reserved))
      // The inset iPad sidebar occupies ten points beyond its requested column width.
      let inset: CGFloat = 10
      let sidebarSpace = visibility.wrappedValue == .detailOnly ? 0 : (sidebarWidth ?? primary) + inset
      let available = width - sidebarSpace - hairline
      let ideal = preferredPanelWidth ?? (width - primary - inset - 500 - hairline)
      let panelWidth = panel == nil ? 0 : PanelColumns.panelWidth(ideal, available: available)

      let motion = PanelColumns.animation(reduceMotion: reduceMotion)

      // A native three-column split animates the supplementary column with the sidebar.
      // Keep the panel outside that transition so its navigation stack never moves.
      ZStack(alignment: .trailing) {
        NavigationSplitView(columnVisibility: columns) {
          sidebar
            .onGeometryChange(for: CGFloat.self, of: \.size.width) { if $0 > 0 { sidebarWidth = $0 } }
            .toolbar(removing: showsRevealButton ? .sidebarToggle : nil)
            .withholdsPageBackground()
            .modifier(SidebarSurface())
            // Outermost: a preference transformed around it would keep the width from the split.
            .navigationSplitViewColumnWidth(min: min(340, primary), ideal: primary, max: 400)
        } detail: {
          detail()
            .modifier(HomeTabInset())
            .transaction(value: panel != nil) { $0.animation = nil }
            #if os(iOS)
              .background { SplitPresentation(visibility: visibility, hasPanel: panel != nil, appearance: appearance) }
              .toolbar {
                if #available(iOS 26, *), showsRevealButton {
                  ToolbarItem(placement: .topBarLeading) {
                    Button {
                      withAnimation { visibility.wrappedValue = .all }
                    } label: {
                      Label(l.shared("titleBar.sidebar.show"), systemImage: "sidebar.leading")
                      .labelStyle(.iconOnly)
                      .font(.body)
                      .frame(width: 44, height: 44)
                      .glassEffect(.regular.interactive(), in: .circle)
                    }
                    .buttonStyle(.plain)
                  }
                  .sharedBackgroundVisibility(.hidden)
                }
              }
            #endif
        }
        .navigationSplitViewStyle(.balanced)
        // The split starts below the status bar, so nothing inside it draws there.
        .continuesPageBackground()
        .padding(.trailing, panel == nil ? 0 : panelWidth + hairline)

        if let panel {
          HStack(spacing: 0) {
            if hairline > 0 { Divider() }
            // A stack flush against the top edge extends its bar into the system safe area.
            NavigationStack { panel }
              .padding(.top, 1 / scale)
              // That gap also keeps the page's background out of the status bar's area.
              .continuesPageBackground()
              .frame(width: panelWidth)
          }
          #if os(iOS)
            .modifier(
              PanelEdge(panelWidth: panelWidth, available: available, windowWidth: width) { width in
                preferredPanelWidth = width
              })
          #endif
          .geometryGroup()
          .transition(.move(edge: .trailing))
        }
      }
      .animation(motion, value: panel != nil)
    }
  }
}

#if os(iOS)
  private struct SplitPresentation: UIViewControllerRepresentable {
    let visibility: Binding<NavigationSplitViewVisibility>
    let hasPanel: Bool
    let appearance: SplitAppearance

    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) {
      controller.appearance = appearance
      controller.visibility = visibility
      controller.hasPanel = hasPanel
      controller.updateMinimumWidth()
    }

    final class Controller: UIViewController {
      var visibility: Binding<NavigationSplitViewVisibility>?
      var hasPanel = false
      var appearance: SplitAppearance?
      private let edge = SidebarEdge()

      override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        appearance?.followsWindow = false
        appearance?.held = nil
        // UIKit retains an offscreen split's old layout until its next appearance. Apply
        // the window's choice before it can animate the old layout into the new tab.
        applyVisibility()
      }

      override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        // A split shown for the first time takes its default layout only now.
        applyVisibility()
        updateMinimumWidth()
        // From here on a change is someone's choice. Waiting for `viewDidAppear` would drop the ones made while the
        // tabs are still changing over, which takes up to a second.
        appearance?.followsWindow = true
        if #available(iOS 26, *), let split = splitViewController {
          edge.watch(split)
        }
      }

      override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        appearance?.followsWindow = false
        appearance?.held = visibility?.wrappedValue
        edge.stop()
      }

      private func applyVisibility() {
        guard let split = splitViewController, !split.isCollapsed, let visibility else { return }
        let hidden = visibility.wrappedValue == .detailOnly
        guard hidden != (split.displayMode == .secondaryOnly) else { return }
        UIView.performWithoutAnimation {
          if hidden { split.hide(.primary) } else { split.show(.primary) }
          split.view.layoutIfNeeded()
        }
      }

      func updateMinimumWidth() {
        // UIKit otherwise switches to an overlay while dragging toward the minimum session width.
        guard #available(iOS 26, *), hasPanel, let split = splitViewController,
          split.minimumSecondaryColumnWidth != PanelColumns.minimumSession
        else { return }
        split.minimumSecondaryColumnWidth = PanelColumns.minimumSession
        split.preferredSecondaryColumnWidth = PanelColumns.minimumSession
      }
    }
  }
#endif

/// A tagged row lets the list validate a proposed selection before the detail changes.
struct HomeDestinationRow<Route: Hashable, Content: View>: View {
  let route: Route
  @ViewBuilder let content: () -> Content
  @Environment(\.usesHomeColumns) private var usesHomeColumns

  var body: some View {
    if usesHomeColumns {
      content().tag(route).accessibilityAddTraits(.isButton)
    } else {
      NavigationLink(value: route, label: content)
    }
  }
}
