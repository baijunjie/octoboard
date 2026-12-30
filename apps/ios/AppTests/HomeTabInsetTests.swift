import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The row reserved for the iPad tabs keeps its height, and the page's own background fills it and the safe areas.
@MainActor
@Suite struct HomeTabInsetTests {
  private let red: [UInt8] = [255, 0, 0, 255]
  private let windowWidth: CGFloat = 744

  @Test(arguments: [CGFloat(744), CGFloat(1024), CGFloat(1366)])
  func onlyAColumnExtendingIntoTheCenteredRowNeedsSpace(windowWidth: CGFloat) {
    let gap = (windowWidth - HomeTabHost.barWidth(in: windowWidth)) / 2
    #expect(!HomeTabHost.overlapsBar(sideWidth: 0, windowWidth: windowWidth))
    #expect(!HomeTabHost.overlapsBar(sideWidth: gap, windowWidth: windowWidth))
    #expect(HomeTabHost.overlapsBar(sideWidth: gap + 1, windowWidth: windowWidth))
  }

  @Test func theDeclaredBackgroundFillsWhatThePageLeaves() async throws {
    let host = HomeTabHost()
    let (window, view) = try shown(Color.blue.declaresPageBackground(.green), host: host)
    defer { window.isHidden = true }
    let image = await drawn(view)
    let edge = view.bounds.maxY - view.safeAreaInsets.bottom
    let page = try pixel(image, y: view.bounds.midY)
    let top = try pixel(image, y: view.safeAreaInsets.top / 2)
    #expect(top != page && top != red)
    #expect(try pixel(image, y: edge - HomeTabHost.height - 4) == page, "The page must end where the row starts")
    for y in [edge - HomeTabHost.height + 4, edge - 4, view.bounds.maxY - 4] {
      #expect(try pixel(image, y: y) == top)
    }
  }

  @Test func aScrollingPageCanPassBehindTheTabsAndClearThemAtTheEnd() async throws {
    let host = HomeTabHost()

    let (topWindow, topView) = try shown(scrollPage(anchor: .top), host: host, scrolling: true)
    defer { topWindow.isHidden = true }
    let top = await drawn(topView)
    let topEdge = topView.bounds.maxY - topView.safeAreaInsets.bottom
    let contentColor = try pixel(top, y: topView.bounds.midY)
    let backgroundColor = try pixel(top, y: 4)
    try #require(contentColor != backgroundColor && contentColor != red)
    #expect(try pixel(top, y: topEdge - 4) == contentColor, "Rows can scroll behind the tabs")

    let (endWindow, endView) = try shown(scrollPage(anchor: .bottom), host: host, scrolling: true)
    defer { endWindow.isHidden = true }
    let end = await drawn(endView)
    let endEdge = endView.bounds.maxY - endView.safeAreaInsets.bottom
    #expect(try pixel(end, y: endView.bounds.midY) == contentColor)
    #expect(
      try pixel(end, y: endEdge - HomeTabHost.height + 4) == backgroundColor, "The final row clears the tabs")
  }

  private func scrollPage(anchor: UnitPoint) -> some View {
    ScrollView {
      Color.blue.frame(height: 3000)
    }
    .defaultScrollAnchor(anchor)
    .declaresPageBackground(.green)
  }

  @Test(arguments: [CGFloat(744), CGFloat(1133)])
  func aTabBarStillUsingTheOtherOrientationKeepsItsSpace(pageWidth: CGFloat) {
    let host = HomeTabHost()
    let barWidth: CGFloat = pageWidth == 744 ? 1133 : 744
    let page = HomeTabHost.Edge(width: pageWidth, bottom: 700)
    let bar = HomeTabHost.Edge(width: barWidth, bottom: page.bottom + HomeTabHost.height + 10)
    host.barEdge = bar
    host.keyboardPresented = true

    #expect(bar.overlap(by: page) == 0)
    #expect(host.inset(at: page) == HomeTabHost.height)
  }

  @Test func differentBottomsAtTheSameWidthKeepTheRowUntilTheKeyboardAppears() {
    let host = HomeTabHost()
    host.barEdge = .init(width: windowWidth, bottom: 1113)
    let page = HomeTabHost.Edge(width: windowWidth, bottom: 724)

    #expect(host.inset(at: page) == HomeTabHost.height)

    host.keyboardPresented = true
    #expect(host.inset(at: page) == 0)

    host.keyboardPresented = false
    #expect(host.inset(at: page) == HomeTabHost.height)
  }

  @Test func aKeyboardOverTheRowGivesItBackToThePage() async throws {
    let host = HomeTabHost()
    let (window, view) = try shown(Color.blue.declaresPageBackground(.green), host: host)
    defer { window.isHidden = true }
    let original = await drawn(view)
    let edge = view.bounds.maxY - view.safeAreaInsets.bottom
    let page = try pixel(original, y: view.bounds.midY)
    let row = try pixel(original, y: edge - 4)
    try #require(page != row)

    host.keyboardPresented = true
    host.barEdge = .init(width: windowWidth, bottom: edge + HomeTabHost.height / 2)
    let partlyCovered = await drawn(view)
    #expect(try pixel(partlyCovered, y: edge - HomeTabHost.height * 0.75) == page)
    #expect(try pixel(partlyCovered, y: edge - HomeTabHost.height * 0.25) == row)

    host.barEdge = .init(width: windowWidth, bottom: edge + HomeTabHost.height)
    let covered = await drawn(view)
    #expect(try pixel(covered, y: edge - 4) == page)

    host.barEdge = .init(width: windowWidth, bottom: edge)
    let uncovered = await drawn(view)
    #expect(try pixel(uncovered, y: edge - 4) == row)
  }

  @Test func aPlainPageIsLeftAsItIs() async throws {
    let (window, view) = try shown(Color.blue, host: HomeTabHost())
    defer { window.isHidden = true }
    let image = await drawn(view)
    #expect(try pixel(image, y: view.bounds.maxY - 4) == red)
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func aFormInAStackOfItsOwnHasOneBackground(style: UIUserInterfaceStyle) async throws {
    let page = NavigationStack {
      Form { Text(verbatim: "Row") }
        .scrollEdgeFade()
        .groupedPageBackground()
        .navigationTitle(Text(verbatim: "Page"))
        .navigationBarTitleDisplayModeInline()
    }
    let (window, view) = try shown(page, host: HomeTabHost(), style: style)
    defer { window.isHidden = true }
    let image = await drawn(view)
    let edge = view.bounds.maxY - view.safeAreaInsets.bottom
    let middle = try pixel(image, y: view.bounds.midY)
    #expect(middle != red)
    for y in [view.safeAreaInsets.top / 2, edge - HomeTabHost.height / 2, view.bounds.maxY - 4] {
      let color = try pixel(image, y: y)
      #expect(zip(color, middle).allSatisfy { abs(Int($0) - Int($1)) <= 2 }, "\(y): \(color), not \(middle)")
    }
  }

  /// The split starts below the status bar, where only what is behind it shows.
  @Test(
    .enabled(if: UIDevice.current.userInterfaceIdiom == .pad),
    arguments: [NavigationSplitViewVisibility.all, .detailOnly])
  func aSplitHasItsDetailsBackgroundBehindTheStatusBar(sidebar: NavigationSplitViewVisibility) async throws {
    let split = HomeSplitView {
      Color.yellow.declaresPageBackground(.yellow)
    } detail: {
      NavigationStack { Color.blue.declaresPageBackground(.green) }
    }
    let (window, view) = try shown(
      split.environment(\.homeSidebar, HeldBinding { .constant(sidebar) }), host: HomeTabHost())
    defer { window.isHidden = true }
    let image = await drawn(view)
    let (reference, bare) = try shown(Color.green.ignoresSafeArea(), host: HomeTabHost())
    defer { reference.isHidden = true }
    let green = try pixel(await drawn(bare), y: 4)
    #expect(try pixel(image, y: 4) == green)
  }

  /// `page` over the row for the tabs, in a window that shows red wherever nothing is drawn.
  private func shown(
    _ page: some View, host: HomeTabHost, style: UIUserInterfaceStyle = .light, scrolling: Bool = false
  ) throws -> (UIWindow, UIView) {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let controller = UIHostingController(
      rootView: page.modifier(HomeTabInset(scrolling: scrolling))
        .environment(\.homePicker, host)
        .environment(\.homeTabOwner, .devices)
        .environment(\.homeWindowWidth, windowWidth))
    let window = UIWindow(windowScene: scene)
    window.overrideUserInterfaceStyle = style
    window.rootViewController = controller
    controller.view.backgroundColor = .red
    controller.additionalSafeAreaInsets = UIEdgeInsets(top: 40, left: 0, bottom: 34, right: 0)
    window.isHidden = false
    return (window, controller.view)
  }
}
