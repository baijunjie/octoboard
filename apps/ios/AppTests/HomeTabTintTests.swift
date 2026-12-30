import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct HomeTabTintTests {
  @Test(arguments: [(false, false), (false, true), (true, true)])
  func aPresentationDimmingItsPresenterKeepsTheHomeTabsTint(columns: Bool, hidden: Bool) async throws {
    guard #available(iOS 26, *) else { return }

    let tabs = HomeTabHost()
    let icon = SessionsTabIconSource()
    icon.icon = SessionsTabIcon(
      tab: columns ? nil : .sessions, scheme: .light, accent: .blue, waiting: false, locked: false, inline: false)
    let host = HostedView(
      TabView(selection: .constant(HomeTab.sessions)) {
        Tab("Sessions", systemImage: "bubble.left", value: HomeTab.sessions) {
          Text("Sessions").homeTabBar(.sessions, hidden: hidden)
        }
      }
      .environment(\.homePicker, tabs)
      .environment(\.usesHomeColumns, columns)
      .environment(\.sessionsTabIcon, icon), side: 360)
    await eventually { tabs.controller != nil }
    let content = try #require(tabs.controller?.view)
    let presenter = try #require(host.window.rootViewController?.view)
    content.tintColor = .systemBlue
    let initial = content.tintColor

    // UIKit applies this mode independently of the scrim that the presentation draws.
    presenter.tintAdjustmentMode = .dimmed
    #expect(content.tintAdjustmentMode == .normal)
    #expect(content.tintColor == initial)
    presenter.tintAdjustmentMode = .automatic
    #expect(content.tintColor == initial)
  }
}
