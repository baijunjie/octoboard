import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A panel's page is clipped while it slides, but its background still fills the bottom safe area.
@MainActor
@Suite struct PanelPageClipTests {
  @Test func theClipTakesInOnlyTheBottomInset() {
    let page = CGRect(x: 20, y: 100, width: 300, height: 500)
    let clip = PanelPageClip(bottomInset: 34).path(in: page).boundingRect
    #expect(clip == CGRect(x: 20, y: 100, width: 300, height: 534))
  }

  @Test func theEmptyProcessesPageFillsTheBottomSafeArea() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: ErrorCenter())
    let host = UIHostingController(
      rootView: PanelContent(client: client, kind: .processes, owner: .consoleSession("s"), pageChange: 0)
        .environment(\.panelModels, PanelModels()))
    let window = UIWindow(windowScene: scene)
    defer { window.isHidden = true }
    window.overrideUserInterfaceStyle = .light
    window.rootViewController = host
    // Whatever the page leaves uncovered shows red.
    host.view.backgroundColor = .red
    window.isHidden = false
    // The inset grows as it does under a keyboard. It is set here, so any simulator has one.
    for bottom: CGFloat in [34, 300] {
      host.additionalSafeAreaInsets = UIEdgeInsets(top: 40, left: 0, bottom: bottom, right: 0)
      let image = await drawn(host.view)
      let bounds = host.view.bounds
      let insets = host.view.safeAreaInsets
      try #require(insets.top >= 40 && insets.bottom >= bottom)
      let red = try pixel(image, y: insets.top / 2)
      let page = try pixel(image, y: insets.top + 20)
      #expect(red != page, "The page must stay clipped below the navigation bar")
      #expect(try pixel(image, y: bounds.maxY - insets.bottom + 4) == page)
      #expect(try pixel(image, y: bounds.maxY - 4) == page)
    }
  }
}
