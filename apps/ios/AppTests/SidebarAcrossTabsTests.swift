import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

/// Every tab's split shows the window's one choice, and a split laid out as its tab opens never changes it.
@MainActor
@Suite(
  .serialized, .timeLimit(.minutes(1)), .enabled { await MainActor.run { UIDevice.current.userInterfaceIdiom == .pad } }
)
struct SidebarAcrossTabsTests {
  @Test(arguments: [false, true])
  func nativeReportsOnlyPublishTheFinalChoiceAfterTheCallbackReturns(endsHidden: Bool) async {
    let split = SplitAppearance()
    let window = ReportedSidebar()
    split.followsWindow = true

    split.report(.detailOnly, to: window.binding, transaction: Transaction())
    split.report(.all, to: window.binding, transaction: Transaction())
    if endsHidden { split.report(.detailOnly, to: window.binding, transaction: Transaction()) }

    #expect(window.writes.isEmpty, "A native callback must finish before publishing to the window")
    await afterNativeCallbacks()
    #expect(window.writes == (endsHidden ? [.detailOnly] : []))
    #expect(window.visibility == (endsHidden ? .detailOnly : .all))
  }

  @Test func aReportFromBeforeTheSplitLeftDoesNotApplyOnReturn() async {
    let split = SplitAppearance()
    let window = ReportedSidebar()
    split.followsWindow = true

    split.report(.detailOnly, to: window.binding, transaction: Transaction())
    split.followsWindow = false
    split.followsWindow = true

    await afterNativeCallbacks()
    #expect(window.writes.isEmpty)
    #expect(window.visibility == .all)

    split.report(.detailOnly, to: window.binding, transaction: Transaction())
    await afterNativeCallbacks()
    #expect(window.writes == [.detailOnly])
    #expect(window.visibility == .detailOnly)
  }

  @Test func aPendingReportDoesNotWriteOverAChoiceMadeInTheMeantime() async {
    let split = SplitAppearance()
    let window = ReportedSidebar()
    split.followsWindow = true

    split.report(.detailOnly, to: window.binding, transaction: Transaction())
    window.visibility = .detailOnly

    await afterNativeCallbacks()
    #expect(window.writes.isEmpty)
    #expect(window.visibility == .detailOnly)
  }

  /// Lets work already queued by the callbacks run before checking the window's choice.
  private func afterNativeCallbacks() async {
    await withCheckedContinuation { continuation in
      DispatchQueue.main.async { continuation.resume() }
    }
  }

  private final class ReportedSidebar {
    var visibility: NavigationSplitViewVisibility = .all
    private(set) var writes: [NavigationSplitViewVisibility] = []

    var binding: Binding<NavigationSplitViewVisibility> {
      Binding(
        get: { self.visibility },
        set: {
          self.writes.append($0)
          self.visibility = $0
        })
    }
  }

  @Test func aTabOpenedForTheFirstTimeKeepsTheSidebarHidden() async throws {
    let tabs = try Tabs()
    defer { tabs.close() }
    try await tabs.open(0)
    try await tabs.setSidebar(shown: false)
    for tab in [1, 2, 0] {
      try await tabs.open(tab)
      #expect(try tabs.split().displayMode == .secondaryOnly, "Tab \(tab)")
      #expect(tabs.window.sidebar == .detailOnly, "Tab \(tab)")
    }
  }

  @Test func aTabLeftBeforeTheSidebarWasHiddenAndShownKeepsItShown() async throws {
    let tabs = try Tabs()
    defer { tabs.close() }
    try await tabs.open(2)
    for tab in [0, 1, 2, 0] {
      try await tabs.open(tab)
      #expect(try tabs.split().displayMode == .oneBesideSecondary, "Tab \(tab)")
      #expect(tabs.window.sidebar == .all, "Tab \(tab)")
      try await tabs.setSidebar(shown: false)
      try await tabs.setSidebar(shown: true)
    }
  }

  @Test func aTabReturnsWithoutPlayingTheChangesItMissed() async throws {
    let tabs = try Tabs()
    defer { tabs.close() }
    try await tabs.open(0)
    for (tab, last) in [(1, true), (0, false), (1, true), (0, true)] {
      try await tabs.open(tab)
      // Animated, as the sidebar's buttons make them, and far enough apart for the other tab to take each one in.
      for shown in [!last, last] {
        withAnimation { tabs.window.sidebar = shown ? .all : .detailOnly }
        try await Task.sleep(for: .milliseconds(600))
      }
      try await tabs.open(1 - tab)
      #expect(tabs.window.sidebar == (last ? .all : .detailOnly), "Leaving tab \(tab)")
      #expect(try tabs.split().displayMode == (last ? .oneBesideSecondary : .secondaryOnly), "Leaving tab \(tab)")
    }
  }

  @Test func aChangeMadeAsSoonAsATabIsOnScreenIsKept() async throws {
    let tabs = try Tabs()
    defer { tabs.close() }
    try await tabs.open(0)
    // Each tab opens for the first time, then again.
    for (tab, shown) in [(1, false), (2, true), (1, false), (2, true)] {
      try await tabs.show(tab)
      try await tabs.setSidebar(shown: shown)
    }
    try await tabs.open(0)
    #expect(tabs.window.sidebar == .all)
  }

  @Test(arguments: [CGFloat(680), CGFloat(744), CGFloat(756)])
  func aPortraitWindowOpensWithTheSidebarBesideItsSelectedSession(width: CGFloat) async throws {
    let saved = SavedList()
    defer { saved.discard() }
    let model = saved.model()
    let snapshot = ProtocolFixtures.snapshot(
      workspaces: [ProtocolFixtures.workspace(id: "work", name: "Work")],
      sessions: [ProtocolFixtures.session(id: "session", workspace: "work", title: "Selected session")])
    let link = ScriptedLink(deviceID: "portrait") { $0.deliver(snapshot) }
    let client = model.devices.add(id: "portrait", name: "Mac", link: link)
    defer { model.devices.remove(id: client.id) }
    await eventually { client.isConnected && client.store.hasSnapshot }
    try #require(client.isConnected && client.store.hasSnapshot)
    model.show(device: client.id, session: "session")
    try #require(model.navigation[client.id]?.detailSession == "session")

    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame.size = CGSize(width: width, height: 1133)
    let host = AppearanceHost(
      rootView: DevicesRoot(model: model) { _ in EmptyView() }.environment(\.scenePhase, .inactive))
    window.rootViewController = host
    defer { window.isHidden = true }
    window.isHidden = false
    window.layoutIfNeeded()

    let appControlsColumns: Bool
    if #available(iOS 27, *) {
      appControlsColumns = true
    } else {
      #if DEBUG
        appControlsColumns = UserDefaults.standard.bool(forKey: "sessionColumns")
      #else
        appControlsColumns = false
      #endif
    }

    // Read the first layout that exposes the selected session, before a later layout can correct the sidebar.
    if appControlsColumns {
      var opening: (sidebar: CGRect?, session: CGRect)?
      await eventually {
        let stacks = Self.visibleControllers(UINavigationController.self, in: window)
        func frame(named title: String) -> CGRect? {
          guard
            let stack = stacks.first(where: {
              $0.navigationBar.topItem?.title == title || $0.topViewController?.title == title
            }), let view = stack.viewIfLoaded
          else { return nil }
          return view.convert(view.bounds, to: window)
        }
        guard let session = frame(named: "Selected session"), !session.isEmpty else { return false }
        opening = (frame(named: "Sessions"), session)
        return true
      }
      let frames = try #require(opening)
      let sidebar = try #require(frames.sidebar)
      #expect(sidebar.intersection(window.bounds).width >= 240)
      #expect(frames.session.intersection(window.bounds).width >= 240)
      #expect(sidebar.maxX <= frames.session.minX + 1)
    } else {
      var opening: (split: UISplitViewController, mode: UISplitViewController.DisplayMode)?
      await eventually {
        let split = Self.visibleSplits(in: window).first {
          guard let detail = $0.viewController(for: .secondary)?.viewIfLoaded else { return false }
          return detail.window === window && !detail.bounds.isEmpty
        }
        opening = split.map { ($0, $0.displayMode) }
        return opening != nil
      }
      #expect(opening?.mode == .oneBesideSecondary)

      if #available(iOS 26, *) {
        let split = try #require(opening?.split)
        #expect(split.minimumSecondaryColumnWidth == 240)
      }
    }

    // Let UIKit finish opening the host before hiding the window.
    await eventually { host.appeared }
  }

  @available(iOS 26, *)
  @Test(arguments: [CGFloat(744), CGFloat(834)])
  func sidebarAndSessionShareTheSameMinimumWidth(width: CGFloat) async throws {
    let tabs = try Tabs(size: CGSize(width: width, height: 1133))
    defer { tabs.close() }
    try await tabs.open(0)
    try await tabs.expectSidebar(shown: true)
    let split = try tabs.split()
    #expect(split.minimumPrimaryColumnWidth == 240)
    #expect(split.minimumSecondaryColumnWidth == 240)

    let available = split.view.bounds.width
    let maximum = split.maximumPrimaryColumnWidth
    #expect(maximum > 400)
    #expect(maximum <= available - 240)
    // The sidebar and divider can consume some of the window beyond the requested column width.
    #expect(maximum >= available - 240 - 20)
  }

  @available(iOS 26, *)
  @Test func keyboardShortenedPortraitKeepsItsWiderSidebarLimit() async throws {
    let width: CGFloat = 756
    let tabHost = HomeTabHost()
    // The tab bar measures the full portrait window while the keyboard reduces the proposed page height.
    tabHost.barEdge = .init(width: width, bottom: 1133)
    tabHost.keyboardPresented = true
    let tabs = try Tabs(size: CGSize(width: width, height: 650), tabHost: tabHost)
    defer { tabs.close() }
    try await tabs.open(0)
    try await tabs.expectSidebar(shown: true)
    let split = try tabs.split()
    try #require(split.view.bounds.height < split.view.bounds.width)

    #expect(split.minimumPrimaryColumnWidth == 240)
    #expect(split.maximumPrimaryColumnWidth > 400)
    #expect(split.maximumPrimaryColumnWidth <= width - 240)
  }

  @available(iOS 26, *)
  @Test func landscapeSidebarKeepsIts260To400PointBounds() async throws {
    let tabs = try Tabs(size: CGSize(width: 1133, height: 756))
    defer { tabs.close() }
    try await tabs.open(0)
    try await tabs.expectSidebar(shown: true)
    let split = try tabs.split()
    #expect(split.minimumPrimaryColumnWidth == 260)
    #expect(split.maximumPrimaryColumnWidth == 400)
  }

  @available(iOS 26, *)
  @Test(arguments: [CGSize(width: 756, height: 1133), CGSize(width: 1133, height: 756)])
  func primaryMaximumReturnsToTheOrientationLimitAfterUIKitResetsIt(size: CGSize) async throws {
    let tabs = try Tabs(size: size)
    defer { tabs.close() }
    try await tabs.open(0)
    try await tabs.expectSidebar(shown: true)
    let split = try tabs.split()
    let original = split.maximumPrimaryColumnWidth
    let portrait = size.height > size.width
    if portrait {
      try #require(original > 400)
    } else {
      try #require(original == 400)
    }

    let reset = portrait ? split.view.bounds.width * 0.4 : 520
    split.maximumPrimaryColumnWidth = reset
    #expect(split.maximumPrimaryColumnWidth == reset)

    await eventually { split.maximumPrimaryColumnWidth == original }
    #expect(split.maximumPrimaryColumnWidth == original)
    try await tabs.expectSidebar(shown: true)
  }

  @available(iOS 26, *)
  @Test func portraitPreferredDetailWidthReturnsAfterAnIndependentReset() async throws {
    let tabs = try Tabs(size: CGSize(width: 756, height: 1133))
    defer { tabs.close() }
    try await tabs.open(0)
    try await tabs.expectSidebar(shown: true)
    let split = try tabs.split()
    await eventually { split.preferredSecondaryColumnWidth == 240 }
    try #require(split.preferredSecondaryColumnWidth == 240)
    try #require(split.minimumSecondaryColumnWidth == 240)

    // UIKit can reset the preferred width while leaving the minimum set.
    split.preferredSecondaryColumnWidth = UISplitViewController.automaticDimension
    #expect(split.preferredSecondaryColumnWidth == UISplitViewController.automaticDimension)
    #expect(split.minimumSecondaryColumnWidth == 240)

    await eventually { split.preferredSecondaryColumnWidth == 240 }
    #expect(split.preferredSecondaryColumnWidth == 240)
    #expect(split.minimumSecondaryColumnWidth == 240)
    try await tabs.expectSidebar(shown: true)
  }

  @Test func aShownSidebarReturnsToItsColumnAfterAnOverlayLayout() async throws {
    let tabs = try Tabs(size: CGSize(width: 744, height: 1133))
    defer { tabs.close() }
    try await tabs.open(0)
    let split = try tabs.split()
    try #require(split.displayMode == .oneBesideSecondary)

    // Reproduce UIKit selecting an overlay during a layout change without touching the sidebar toggle.
    UIView.performWithoutAnimation {
      split.preferredSplitBehavior = .overlay
      split.preferredDisplayMode = .oneOverSecondary
      split.view.setNeedsLayout()
      split.view.layoutIfNeeded()
    }
    try await tabs.expectSidebar(shown: true)
    try await tabs.setSidebar(shown: false)
  }

  @available(iOS 26, *)
  @Test func automaticDetailWidthsDoNotLeaveTheSidebarOverTheSession() async throws {
    let tabs = try Tabs(size: CGSize(width: 756, height: 1133))
    defer { tabs.close() }
    try await tabs.open(0)
    try await tabs.expectSidebar(shown: true)
    let split = try tabs.split()

    let automatic = UISplitViewController.automaticDimension
    // SwiftUI can reset both detail widths during a later layout of this same split.
    UIView.performWithoutAnimation {
      split.minimumSecondaryColumnWidth = automatic
      split.preferredSecondaryColumnWidth = automatic
    }
    await eventually { split.minimumSecondaryColumnWidth == 240 }
    try #require(split.minimumSecondaryColumnWidth == 240)
    try await tabs.expectSidebar(shown: true)

    // The width updates can also arrive on separate passes.
    split.preferredSecondaryColumnWidth = automatic
    await afterNativeCallbacks()
    split.minimumSecondaryColumnWidth = automatic
    await eventually { split.minimumSecondaryColumnWidth == 240 }
    #expect(split.minimumSecondaryColumnWidth == 240)
    try await tabs.expectSidebar(shown: true)
    try await tabs.setSidebar(shown: false)
    try await tabs.setSidebar(shown: true)
  }

  @available(iOS 26, *)
  @Test func detailWidthsReturnAfterAnAppSheetDismisses() async throws {
    let sheets = SheetPresenter()
    let tabs = try Tabs(size: CGSize(width: 756, height: 1133), sheets: sheets)
    defer { tabs.close() }
    try await tabs.open(0)
    try await tabs.expectSidebar(shown: true)

    sheets.present(SheetRoute(id: "new-session") { Text("Open session") })
    await eventually { tabs.hasPresentedSheet }
    try #require(tabs.hasPresentedSheet)
    let split = try tabs.split()
    let automatic = UISplitViewController.automaticDimension
    UIView.performWithoutAnimation {
      split.preferredSecondaryColumnWidth = automatic
      split.minimumSecondaryColumnWidth = automatic
    }
    await afterNativeCallbacks()
    #expect(split.minimumSecondaryColumnWidth == automatic)
    #expect(split.preferredSecondaryColumnWidth == automatic)

    sheets.dismiss()
    await eventually {
      !tabs.hasPresentedSheet && split.minimumSecondaryColumnWidth == 240 && split.preferredSecondaryColumnWidth == 240
    }
    try #require(!tabs.hasPresentedSheet)
    #expect(split.minimumSecondaryColumnWidth == 240)
    #expect(split.preferredSecondaryColumnWidth == 240)
    try await tabs.expectSidebar(shown: true)
  }

  @Test(arguments: [CGFloat(744), CGFloat(1024)])
  func aSwipeStartCountsAsAnEdgeOnlyInTheOuter24Points(width: CGFloat) {
    let edge = SideSwipeGesture.Coordinator.edge(at:width:)
    #expect(edge(0, width) == .leading)
    #expect(edge(23.5, width) == .leading)
    #expect(edge(24, width) == nil)
    #expect(edge(width / 2, width) == nil)
    #expect(edge(width - 24, width) == nil)
    #expect(edge(width - 23.5, width) == .trailing)
    #expect(edge(width, width) == .trailing)
  }

  @Observable @MainActor final class WindowState {
    var tab = 0
    var sidebar: NavigationSplitViewVisibility = .all
    @ObservationIgnored lazy var held = HeldBinding { [unowned self] in
      Binding(
        get: { self.sidebar }, set: { value, transaction in withTransaction(transaction) { self.sidebar = value } })
    }
  }

  private struct Root: View {
    @Bindable var window: WindowState
    let tabHost: HomeTabHost?

    var body: some View {
      TabView(selection: $window.tab) {
        ForEach(0..<3, id: \.self) { tab in
          Tab("Tab \(tab)", systemImage: "circle", value: tab) {
            HomeSplitView {
              List { Text(verbatim: "Sidebar \(tab)") }
            } detail: {
              Text(verbatim: "Detail \(tab)").background { Mark(tab: tab) }
            }
          }
        }
      }
      .environment(\.homeSidebar, window.held)
      .environment(\.homePicker, tabHost)
    }
  }

  /// A window of three tabs, each with a split of its own.
  @MainActor private final class Tabs {
    let window = WindowState()
    private let host: UIWindow

    init(size: CGSize? = nil, sheets: SheetPresenter? = nil, tabHost: HomeTabHost? = nil) throws {
      let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
      host = UIWindow(windowScene: scene)
      if let size { host.frame.size = size }
      let root = Root(window: window, tabHost: tabHost)
      if let sheets {
        host.rootViewController = UIHostingController(
          rootView: root.presentingSheets(sheets, localizer: Localizer(language: "en")))
      } else {
        host.rootViewController = UIHostingController(rootView: root)
      }
      host.isHidden = false
    }

    var hasPresentedSheet: Bool { host.rootViewController?.presentedViewController != nil }

    func close() { host.isHidden = true }

    /// Switches to `tab`, waits for the last one to leave and gives a late report of the opening layout the time to
    /// arrive: UIKit announces nothing that would tell the last one from the others.
    func open(_ tab: Int) async throws {
      window.tab = tab
      try await settle()
      try await Task.sleep(for: .milliseconds(600))
    }

    /// Switches to `tab` and returns as soon as its split is on screen, with the last one still leaving.
    func show(_ tab: Int) async throws {
      try await settle()
      window.tab = tab
      for _ in 0..<2000 where shownSplit == nil { try await Task.sleep(for: .milliseconds(1)) }
      _ = try split()
    }

    /// Waits for the current tab's split to be the only one on screen.
    private func settle() async throws {
      for _ in 0..<300 where shownSplit == nil || shownSplits.count > 1 {
        try await Task.sleep(for: .milliseconds(10))
      }
      try #require(shownSplits.count == 1, "The last tab should have left the screen")
    }

    /// Changes the columns through UIKit, as the system's sidebar button does.
    func setSidebar(shown: Bool) async throws {
      let split = try self.split()
      if shown { split.show(.primary) } else { split.hide(.primary) }
      try await expectSidebar(shown: shown)
    }

    /// The window's choice and the native layout can arrive on separate passes.
    func expectSidebar(shown: Bool) async throws {
      let split = try self.split()
      let expected: NavigationSplitViewVisibility = shown ? .all : .detailOnly
      let mode: UISplitViewController.DisplayMode = shown ? .oneBesideSecondary : .secondaryOnly
      await eventually { window.sidebar == expected && split.displayMode == mode }
      try #require(window.sidebar == expected, "The window should follow a change made on screen")
      try #require(split.displayMode == mode, "The sidebar should be tiled when shown and leave the detail when hidden")
    }

    /// The current tab's split, once it is on screen.
    func split() throws -> UISplitViewController { try #require(shownSplit) }

    private var shownSplit: UISplitViewController? {
      shownSplits.first { $0.view.viewWithTag(Mark.tag(window.tab)) != nil }
    }

    /// The splits on screen: two while one tab takes the place of another.
    private var shownSplits: [UISplitViewController] { SidebarAcrossTabsTests.visibleSplits(in: host) }
  }

  private static func visibleSplits(in window: UIWindow) -> [UISplitViewController] {
    visibleControllers(UISplitViewController.self, in: window)
  }

  private static func visibleControllers<T: UIViewController>(_: T.Type, in window: UIWindow) -> [T] {
    func descendants(of controller: UIViewController) -> [T] {
      ([controller as? T].compactMap { $0 }) + controller.children.flatMap { descendants(of: $0) }
    }
    return window.rootViewController.map { descendants(of: $0).filter { $0.viewIfLoaded?.window === window } } ?? []
  }

  private final class AppearanceHost<Content: View>: UIHostingController<Content> {
    private(set) var appeared = false

    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      appeared = true
    }
  }

  /// Tells the splits of the tabs apart.
  private struct Mark: UIViewRepresentable {
    let tab: Int

    static func tag(_ tab: Int) -> Int { 100 + tab }

    func makeUIView(context: Context) -> UIView {
      let view = UIView()
      view.tag = Self.tag(tab)
      return view
    }

    func updateUIView(_ view: UIView, context: Context) {}
  }
}
