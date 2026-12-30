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
  @Entry var homeWindowWidth: CGFloat = 370
  @Entry var homeSidebarWidth: CGFloat = 370
  @Entry var usesHomeColumns = false
  @Entry var homeSidebar: HeldBinding<NavigationSplitViewVisibility>?
}

struct HomeLabel {
  let full: String
  let short: String

  @MainActor var caption: some View {
    ViewThatFits(in: .horizontal) {
      Text(verbatim: full).padding(.horizontal, 5)
      Text(verbatim: short).allowsTightening(true).minimumScaleFactor(0.7)
    }
    .spokenInFull(full, short: short)
  }

  // UIKit owns compact tab and navigation titles. Reserve the native bar's horizontal margins.
  func compactTab(width: CGFloat, landscape: Bool) -> String {
    #if canImport(UIKit)
      // The floating bar leaves 24 pt at each end. In landscape the symbol sits beside the title.
      let margins: CGFloat = 2 * 24
      let symbolAndGap: CGFloat = landscape ? 34 : 0
      let slot = (width - margins) / CGFloat(HomeTab.allCases.count)
      return fitting(slot - symbolAndGap, font: .systemFont(ofSize: landscape ? 13 : 10, weight: .medium))
    #else
      return full
    #endif
  }

  @MainActor func navigationTitle(width: CGFloat, size: DynamicTypeSize, large: Bool) -> Text {
    Text(verbatim: compactTitle(width: width, size: size, large: large))
      .accessibilityLabel(Text(verbatim: full))
  }

  @MainActor func compactTitle(width: CGFloat, size: DynamicTypeSize, large: Bool) -> String {
    #if canImport(UIKit)
      let traits = UITraitCollection { $0.preferredContentSizeCategory = UIContentSizeCategory(size) }
      if large {
        let margins: CGFloat = 2 * 20
        let points = UIFont.preferredFont(forTextStyle: .largeTitle, compatibleWith: traits).pointSize
        return fitting(width - margins, font: .systemFont(ofSize: points, weight: .bold))
      }
      // Keep the inline title centered opposite a 44 pt Add target, inset and gap.
      let controls: CGFloat = 2 * (44 + 20 + 8)
      return fitting(width - controls, font: .preferredFont(forTextStyle: .headline, compatibleWith: traits))
    #else
      return full
    #endif
  }

  #if canImport(UIKit)
    private func fitting(_ available: CGFloat, font: UIFont) -> String {
      ceil((full as NSString).size(withAttributes: [.font: font]).width) <= available ? full : short
    }
  #endif
}

extension Localizer {
  var devicesTitle: HomeLabel { HomeLabel(full: shared("remoteDevices.label"), short: app("home.devices")) }
  var tasksTitle: HomeLabel { HomeLabel(full: shared("scheduledTasks.label"), short: app("home.scheduledTasks")) }
}

extension View {
  func homeSidebarTitle(_ title: String) -> some View {
    homeSidebarTitle(HomeLabel(full: title, short: title))
  }

  func homeSidebarTitle(_ title: HomeLabel) -> some View {
    modifier(HomeSidebarTitle(title: title))
  }
}

private struct HomeSidebarTitle: ViewModifier {
  let title: HomeLabel
  @Environment(\.homeSidebarWidth) private var width

  func body(content: Content) -> some View {
    content.navigationTitle(Text(verbatim: title.full))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        // Keep the navigation bar's name while replacing its centered title with one leading heading.
        ToolbarItem(placement: .principal) {
          Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
        }
        HomeTitleItem(maxWidth: HomeSidebarHeading.maximumWidth) {
          HomeSidebarHeading(title: title, column: width)
        }
      }
  }
}

struct HomeSidebarHeading: View {
  static let maximumWidth: CGFloat = 180
  let title: HomeLabel
  let column: CGFloat

  private var inset: CGFloat {
    // The inset sidebar extends past the toolbar's leading content margin on iPadOS 26.
    if #available(iOS 26, macOS 26, *) { return 11 }
    return 0
  }

  var body: some View {
    // Reserve Add, the native sidebar toggle, the two content margins and the gap between actions.
    let controls: CGFloat = 2 * 44 + 2 * 20 + 8
    CappedWidth(maxWidth: max(0, min(Self.maximumWidth - inset, column - controls))) {
      ViewThatFits(in: .horizontal) {
        Text(verbatim: title.full)
        Text(verbatim: title.short)
      }
      .font(.headline)
      .lineLimit(1)
      .foregroundStyle(.primary)
      .spokenInFull(title.full, short: title.short)
    }
    .padding(.leading, inset)
  }
}

enum PanelColumns {
  enum Layout {
    case wide
    case paired
    case covering
  }

  static func layout(window: CGSize, sidebarHidden: Bool) -> Layout {
    if window.width >= 960 && window.width > window.height { return .wide }
    return sidebarHidden ? .paired : .covering
  }

  static func animation(reduceMotion: Bool) -> Animation? {
    reduceMotion ? nil : .easeInOut(duration: 0.28)
  }

  static let minimumSession: CGFloat = 240
  static let minimumPanel: CGFloat = 220
  static let landscapeSidebarMaximum: CGFloat = 400
  static let landscapePanelMaximum: CGFloat = 400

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
@Observable @MainActor final class SplitAppearance {
  @ObservationIgnored var followsWindow = false {
    didSet { if !followsWindow { pending = nil } }
  }
  @ObservationIgnored private var pending: (() -> Void)?

  // The split can report several modes while UIKit lays out a sheet or rotates the window.
  // Publishing one synchronously asks the same split to lay out again inside its own transition.
  func report(
    _ value: NavigationSplitViewVisibility, to visibility: Binding<NavigationSplitViewVisibility>,
    transaction: Transaction
  ) {
    guard followsWindow, value == .all || value == .detailOnly else { return }
    let original = visibility.wrappedValue
    if value == original {
      pending = nil
      return
    }
    if pending == nil {
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        let change = pending
        pending = nil
        change?()
      }
    }
    pending = {
      guard visibility.wrappedValue == original else { return }
      visibility.transaction(transaction).wrappedValue = value
    }
  }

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
struct HomeSplitView<Sidebar: View, Detail: View, Panel: View, Cover: View>: View {
  @Environment(\.localizer) private var l
  @Environment(\.homePicker) private var tabHost
  @State private var portraitSidebar: CGFloat?
  @State private var landscapeSidebar: CGFloat?
  // On iPadOS 27 the native split can keep 448 pt for the session even with both detail
  // widths set to 240. Keep the same two navigation stacks mounted through rotation.
  private var sessionColumns: Bool {
    #if os(iOS)
      guard Panel.self != EmptyView.self else { return false }
      if #available(iOS 27, *) { return true }
      #if DEBUG
        if UserDefaults.standard.bool(forKey: "sessionColumns") { return true }
      #endif
    #endif
    return false
  }
  @State private var preferredPanelWidth: CGFloat?
  @State private var pairedPanelWidth: CGFloat?
  private let layout: PanelColumns.Layout
  private let scrollingPanel: Bool
  private let panelInDetail: Bool
  /// The sidebar's width as laid out, which the system lets people drag past the one asked for.
  @State private var sidebarFrame: CGRect?
  @Environment(\.layoutDirection) private var direction
  private var sidebarWidth: CGFloat? { sidebarFrame?.width }
  @State private var detailWidth: CGFloat?
  @State private var appearance = SplitAppearance()
  @Environment(\.homeSidebar) private var homeSidebar
  @Environment(\.displayScale) private var scale
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private let sidebar: Sidebar
  private let detail: (CGFloat) -> Detail
  private let panel: Panel?
  private let cover: Cover?

  init(@ViewBuilder sidebar: () -> Sidebar, @ViewBuilder detail: @escaping () -> Detail)
  where Panel == EmptyView, Cover == EmptyView {
    self.sidebar = sidebar()
    self.detail = { _ in detail() }
    panel = nil
    cover = nil
    layout = .wide
    scrollingPanel = false
    panelInDetail = false
  }

  init(
    layout: PanelColumns.Layout, scrollingPanel: Bool, panelInDetail: Bool, @ViewBuilder sidebar: () -> Sidebar,
    @ViewBuilder detail: @escaping (CGFloat) -> Detail,
    panel: () -> Panel?, cover: () -> Cover?
  ) {
    self.sidebar = sidebar()
    self.detail = detail
    self.panel = panel()
    self.cover = cover()
    self.layout = layout
    self.scrollingPanel = scrollingPanel
    self.panelInDetail = panelInDetail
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
      if #available(iOS 26, *) { return (sessionColumns || panel != nil) && visibility.wrappedValue == .detailOnly }
    #endif
    return false
  }

  // The split reads the window's choice, but changes it only once it follows it.
  private var columns: Binding<NavigationSplitViewVisibility> {
    #if os(iOS)
      Binding(
        get: { appearance.held ?? visibility.wrappedValue },
        set: { value, transaction in
          appearance.report(value, to: visibility, transaction: transaction)
        })
    #else
      visibility
    #endif
  }

  @ViewBuilder private func splitContent<Leading: View, Trailing: View>(
    sidebarSpace: CGFloat, limits: ClosedRange<CGFloat>, portrait: Bool, windowWidth: CGFloat,
    @ViewBuilder leading: () -> Leading, @ViewBuilder trailing: () -> Trailing
  ) -> some View {
    if sessionColumns {
      #if os(iOS)
        HStack(spacing: 0) {
          if sidebarSpace > 0 {
            NavigationStack {
              leading()
                .toolbar {
                  ToolbarItem(placement: .topBarTrailing) {
                    Button(l.shared("titleBar.sidebar.hide"), systemImage: "sidebar.leading") {
                      withAnimation(PanelColumns.animation(reduceMotion: reduceMotion)) {
                        visibility.wrappedValue = .detailOnly
                      }
                    }
                    .labelStyle(.iconOnly)
                  }
                }
            }
            .background(Color.sidebarPage.ignoresSafeArea())
            .frame(width: sidebarSpace)
            .transition(.move(edge: .leading))
          }
          NavigationStack { trailing() }
            .frame(maxWidth: .infinity)
            .accessibilityHidden(cover != nil)
        }
        .overlay(alignment: .leading) {
          if sidebarSpace > 0 {
            SidebarGrip(width: sidebarSpace, windowWidth: windowWidth, limits: limits) { value in
              if portrait { portraitSidebar = value } else { landscapeSidebar = value }
            }
            .frame(width: sidebarSpace + 12, alignment: .trailing)
          }
        }
      #endif
    } else {
      NavigationSplitView(columnVisibility: columns) {
        leading()
      } detail: {
        trailing()
      }
      .navigationSplitViewStyle(.balanced)
    }
  }

  var body: some View {
    GeometryReader { geometry in
      let width = geometry.size.width
      let splitFrame = geometry.frame(in: .global)
      // The native sidebar's outer inset varies. Its inner edge already includes it.
      let panelEdge =
        sidebarFrame.map { frame in
          direction == .rightToLeft ? splitFrame.maxX - frame.minX : frame.maxX - splitFrame.minX
        } ?? 0
      let besideSidebar = panelInDetail && visibility.wrappedValue != .detailOnly && panelEdge > 0 && panelEdge < width
      let reserved: CGFloat = panel != nil && layout == .wide ? 680 : 440
      let edge = HomeTabHost.Edge(width: width, bottom: splitFrame.maxY)
      // The tab bar measures through the keyboard. Typing must not switch a tall window to landscape bounds.
      let windowHeight = geometry.size.height + (tabHost?.barEdge?.overlap(by: edge) ?? 0)
      let portrait = width <= windowHeight
      let minimumSidebar: CGFloat = portrait ? PanelColumns.minimumSession : 260
      let primary = max(minimumSidebar, min(370, width - reserved))
      // The inset iPad sidebar occupies ten points beyond its requested column width.
      let inset: CGFloat = sessionColumns ? 0 : 10
      let sidebarLimit =
        portrait ? max(minimumSidebar, width - PanelColumns.minimumSession) : PanelColumns.landscapeSidebarMaximum
      let requested = portrait ? portraitSidebar : landscapeSidebar
      let chosen = min(sidebarLimit, max(minimumSidebar, requested ?? primary))
      let sidebarSpace =
        visibility.wrappedValue == .detailOnly ? 0 : (sessionColumns ? chosen : (sidebarWidth ?? primary) + inset)
      let divider = hairline
      let available = width - sidebarSpace - divider
      let ideal =
        layout == .wide
        ? preferredPanelWidth ?? (width - primary - inset - 500 - hairline)
        : pairedPanelWidth ?? available / 2
      // The native split's inset varies with the window. Cover the actual detail up to its leading edge.
      let coverWidth = cover != nil ? min(width, detailWidth ?? max(0, available)) : 0
      // A panel drag changes the native split's bounds. Reserve the full sidebar range
      // so its new measured width cannot feed back into the next drag limit.
      let panelSpace =
        layout == .wide
        ? min(
          width - inset - PanelColumns.landscapeSidebarMaximum - divider,
          PanelColumns.landscapePanelMaximum + PanelColumns.minimumSession)
        : available
      let panelWidth = PanelColumns.panelWidth(ideal, available: panelSpace)
      let bottomInset = tabHost?.inset(at: edge) ?? 0
      let trailingSpace = panel == nil ? 0 : panelWidth + divider
      let maximumSidebar =
        portrait
        ? max(minimumSidebar, width - trailingSpace - inset - PanelColumns.minimumSession)
        : PanelColumns.landscapeSidebarMaximum
      // During rotation UIKit can still report a detail wider than the new window. Use the
      // sidebar's own width so the detail's layout cannot change the sidebar's scroll margins.
      let underSidebar = HomeTabHost.overlapsBar(sideWidth: sidebarSpace, windowWidth: width)
      let underPanel = HomeTabHost.overlapsBar(sideWidth: panelWidth, windowWidth: width)

      let motion = PanelColumns.animation(reduceMotion: reduceMotion)

      // A native three-column split animates the supplementary column with the sidebar.
      // Keep the panel outside that transition so its navigation stack never moves.
      ZStack(alignment: .trailing) {
        splitContent(
          sidebarSpace: sidebarSpace, limits: minimumSidebar...sidebarLimit, portrait: portrait, windowWidth: width
        ) {
          sidebar
            .environment(\.homeSidebarWidth, sessionColumns ? chosen : sidebarWidth ?? primary)
            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { frame in
              if frame.width > 0 { sidebarFrame = frame }
            }
            .toolbar(removing: showsRevealButton ? .sidebarToggle : nil)
            .modifier(TabClearance(height: cover == nil && underSidebar ? bottomInset : 0, scrolling: true))
            .withholdsPageBackground()
            .modifier(SidebarSurface())
            // Outermost: a preference transformed around it would keep the width from the split.
            .navigationSplitViewColumnWidth(
              min: minimumSidebar, ideal: min(primary, maximumSidebar), max: maximumSidebar)
        } trailing: {
          detail(available)
            .modifier(HomeTabInset(scrolling: panelInDetail && scrollingPanel))
            .onGeometryChange(for: CGFloat.self, of: \.size.width) { if $0 > 0 { detailWidth = $0 } }
            .transaction(value: panel != nil) { $0.animation = nil }
            #if os(iOS)
              .background {
                SplitPresentation(
                  visibility: visibility, appearance: appearance, detailCovered: cover != nil,
                  sidebarMaximum: maximumSidebar)
              }
              .toolbar {
                if #available(iOS 26, *), showsRevealButton {
                  ToolbarItem(placement: .topBarLeading) {
                    Button {
                      withAnimation(motion) { visibility.wrappedValue = .all }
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
        #if os(iOS)
          // The split starts below the status bar. Continue each column's own surface up to the window edge.
          .background(alignment: .leading) {
            if besideSidebar {
              Color.sidebarPage
              .frame(width: panelEdge)
              .ignoresSafeArea(.container, edges: .top)
            }
          }
          .overlay(alignment: .leading) {
            if #available(iOS 26, *), sessionColumns ? sidebarSpace > 0 : besideSidebar {
              SessionShadow().padding(.leading, sessionColumns ? sidebarSpace : panelEdge)
            }
          }
        #endif
        .continuesPageBackground()
        .background { if panelInDetail { Rectangle().fill(.background).ignoresSafeArea() } }
        .padding(.trailing, trailingSpace)

        if let panel {
          HStack(spacing: 0) {
            if divider > 0 { Divider() }
            // A stack flush against the top edge extends its bar into the system safe area.
            NavigationStack { panel }
              .padding(.top, 1 / scale)
              .modifier(TabClearance(height: underPanel ? bottomInset : 0, scrolling: scrollingPanel))
              .continuesPageBackground()
              .background(.background)
              .frame(width: panelWidth)
          }
          #if os(iOS)
            .modifier(
              PanelEdge(panelWidth: panelWidth, available: panelSpace, windowWidth: width) { width in
                if layout == .wide { preferredPanelWidth = width } else { pairedPanelWidth = width }
              })
          #endif
          .geometryGroup()
          .transition(.move(edge: .trailing))
          .zIndex(1)
        }

        if let cover {
          cover
            .padding(.top, 1 / scale)
            .continuesPageBackground()
            .background(.background)
            .frame(width: coverWidth)
            .transition(.move(edge: .bottom))
            .zIndex(2)
        }
      }
      .animation(motion, value: cover != nil)
      .animation(motion, value: panel != nil || panelInDetail)
      // Changing columns moves an already open panel between hosts. Neither host should slide it offscreen.
      .transaction(value: layout) { transaction in
        if panel != nil || panelInDetail {
          transaction.animation = nil
          transaction.disablesAnimations = true
        }
      }
    }
  }
}

#if os(iOS)
  private struct SplitPresentation: UIViewControllerRepresentable {
    let visibility: Binding<NavigationSplitViewVisibility>
    let appearance: SplitAppearance
    let detailCovered: Bool
    let sidebarMaximum: CGFloat
    @Environment(\.sheets) private var sheets

    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) {
      controller.appearance = appearance
      controller.visibility = visibility
      controller.sidebarMaximum = sidebarMaximum
      controller.detailCovered = detailCovered
      controller.presentingSheet = sheets?.current != nil
      controller.configureDetail()
      controller.checkLayout()
    }

    final class Controller: UIViewController {
      var visibility: Binding<NavigationSplitViewVisibility>?
      var appearance: SplitAppearance?
      var sidebarMaximum: CGFloat?
      var detailCovered = false
      var presentingSheet = false
      private let edge = SidebarEdge()
      private var splitBehavior: NSKeyValueObservation?
      private var displayPreference: NSKeyValueObservation?
      private var primaryMaximum: NSKeyValueObservation?
      private var preferredWidth: NSKeyValueObservation?
      private var secondaryWidth: NSKeyValueObservation?
      private var actualMode: NSKeyValueObservation?
      private var configuringColumns = false
      private var checkingLayout = false
      private var correctedOverlayWidth: CGFloat?

      override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        appearance?.followsWindow = false
        appearance?.held = nil
        correctedOverlayWidth = nil
        // UIKit retains an offscreen split's old layout until its next appearance. Apply
        // the window's choice before it can animate the old layout into the new tab.
        applyVisibility()
      }

      override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        // A split shown for the first time takes its default layout only now.
        applyVisibility()
        // Inset columns can switch to overlays without changing the detail view's bounds.
        actualMode = splitViewController?.observe(\.displayMode) { [weak self] _, _ in
          MainActor.assumeIsolated { self?.checkLayout() }
        }
        splitBehavior = splitViewController?.observe(\.preferredSplitBehavior) { [weak self] _, _ in
          MainActor.assumeIsolated { self?.checkLayout() }
        }
        displayPreference = splitViewController?.observe(\.preferredDisplayMode) { [weak self] _, _ in
          MainActor.assumeIsolated { self?.checkLayout() }
        }
        checkLayout()
        // From here on a change is someone's choice. Waiting for `viewDidAppear` would drop the ones made while the
        // tabs are still changing over, which takes up to a second.
        appearance?.followsWindow = true
        if #available(iOS 26, *), let split = splitViewController {
          primaryMaximum = split.observe(\.maximumPrimaryColumnWidth) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.checkLayout() }
          }
          secondaryWidth = split.observe(\.minimumSecondaryColumnWidth) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.checkLayout() }
          }
          preferredWidth = split.observe(\.preferredSecondaryColumnWidth) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.checkLayout() }
          }
          edge.watch(split)
        }
      }

      override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        appearance?.followsWindow = false
        appearance?.held = visibility?.wrappedValue
        primaryMaximum = nil
        preferredWidth = nil
        secondaryWidth = nil
        actualMode = nil
        splitBehavior = nil
        displayPreference = nil
        edge.stop()
      }

      override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        checkLayout()
      }

      override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if correctedOverlayWidth != nil || splitViewController?.displayMode == .oneOverSecondary { checkLayout() }
      }

      func checkLayout() {
        // Wait until SwiftUI has finished applying both the column sizes and the sidebar toggle.
        guard !checkingLayout else { return }
        checkingLayout = true
        DispatchQueue.main.async { [weak self] in
          guard let self else { return }
          defer { checkingLayout = false }
          guard appearance?.followsWindow == true, !presentingSheet, let split = splitViewController, !split.isCollapsed
          else { return }
          configureColumns()
          guard split.displayMode == .oneOverSecondary else {
            correctedOverlayWidth = nil
            return
          }
          // A split that was too narrow during presentation can still be overlaid at its final width.
          let width = split.view.bounds.width
          guard visibility?.wrappedValue == .all, width > 0, correctedOverlayWidth != width else { return }
          correctedOverlayWidth = width
          tileOverlay(split)
        }
      }

      private func applyVisibility() {
        configureColumns()
        configureDetail()
        guard let split = splitViewController, !split.isCollapsed, let visibility else { return }
        let hidden = visibility.wrappedValue == .detailOnly
        if hidden != (split.displayMode == .secondaryOnly) {
          // Settle a retained tab's old visibility before accepting a tap on its native toggle.
          UIView.performWithoutAnimation {
            if hidden { split.hide(.primary) } else { split.show(.primary) }
            split.view.layoutIfNeeded()
          }
        }
        if !hidden { tileOverlay(split) }
      }

      private func tileOverlay(_ split: UISplitViewController) {
        guard split.displayMode == .oneOverSecondary else { return }
        UIView.performWithoutAnimation {
          // UIKit ignores show(.primary) for an overlay. Invalidate a stale preference so UIKit
          // recomputes the actual mode even when the requested mode already says side by side.
          if split.preferredDisplayMode == .oneBesideSecondary { split.preferredDisplayMode = .automatic }
          split.preferredDisplayMode = .oneBesideSecondary
        }
      }

      // Width setters can synchronously start a split transition and lay out the list.
      // Configure before appearance or on the next main-queue turn, never during a
      // SwiftUI update or while a sheet is changing the underlying split's bounds.
      func configureColumns() {
        guard !configuringColumns, !presentingSheet, let split = splitViewController else { return }
        configuringColumns = true
        defer { configuringColumns = false }
        if split.preferredSplitBehavior != .tile { split.preferredSplitBehavior = .tile }
        if #available(iOS 26, *) {
          if let sidebarMaximum, split.maximumPrimaryColumnWidth != sidebarMaximum {
            UIView.performWithoutAnimation { split.maximumPrimaryColumnWidth = sidebarMaximum }
          }
          let resetMinimum = split.minimumSecondaryColumnWidth != PanelColumns.minimumSession
          // UIKit can return just the preferred width to automatic. Preserve explicit drag widths.
          guard resetMinimum || split.preferredSecondaryColumnWidth == UISplitViewController.automaticDimension else {
            return
          }
          UIView.performWithoutAnimation {
            if resetMinimum { split.minimumSecondaryColumnWidth = PanelColumns.minimumSession }
            if split.preferredSecondaryColumnWidth != PanelColumns.minimumSession {
              split.preferredSecondaryColumnWidth = PanelColumns.minimumSession
            }
          }
        }
      }

      func configureDetail() {
        guard let split = splitViewController else { return }
        // SwiftUI's accessibilityHidden leaves the native text editor and navigation title exposed.
        if let detail = split.viewController(for: .secondary)?.viewIfLoaded,
          detail.accessibilityElementsHidden != detailCovered
        {
          detail.accessibilityElementsHidden = detailCovered
          if detailCovered { detail.endEditing(true) }
        }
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
