import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

/// Close and Back keep the color of an uncustomized navigation bar whatever accent the app is set to.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct NavigationButtonTests {
  private func pixels(_ view: some View, in scheme: ColorScheme) throws -> Data {
    let renderer = ImageRenderer(content: view.environment(\.colorScheme, scheme))
    return try #require(renderer.uiImage?.pngData())
  }

  @Test(arguments: [ColorScheme.light, .dark])
  func theGlyphIgnoresTheAccent(scheme: ColorScheme) throws {
    let expected = try pixels(CloseIcon(), in: scheme)
    let accented = CloseIcon().foregroundStyle(.tint)
    for accent in [Color.purple, .green] {
      #expect(try pixels(accented.tint(accent).accentColor(accent), in: scheme) == expected)
    }
  }

  @Test(arguments: [ColorScheme.light, .dark])
  func theColorFollowsTheAppearanceAsTheSystemsDoes(scheme: ColorScheme) {
    var environment = EnvironmentValues()
    environment.colorScheme = scheme
    let system: UIColor = if #available(iOS 26, *) { .label } else { .systemBlue }
    #expect(Color.systemBarButton.resolve(in: environment) == Color(uiColor: system).resolve(in: environment))
  }

  @Test func theSystemsBackKeepsItsOwnColor() async throws {
    var settings = ClientSettings()
    settings.accent = .purple
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(rootView: Pages().modifier(AppAppearance(settings: settings)))
    window.isHidden = false
    defer { window.isHidden = true }
    let root = try #require(window.rootViewController)
    while navigation(root)?.viewControllers.count != 2 {
      try Task.checkCancellation()
      await Task.yield()
    }
    let pages = try #require(navigation(root)?.viewControllers)
    if #available(iOS 26, *) {
      #expect(pages.allSatisfy { $0.navigationItem.backBarButtonItem == nil })
    } else {
      let back = pages.first?.navigationItem.backBarButtonItem
      #expect(back?.tintColor == .systemBlue)
      #expect(back?.title == "List")
    }
    #expect(pages.last?.navigationItem.hidesBackButton == false)
  }

  /// What stands in before iOS 26, which the page above shows only on such a system.
  @Test func theBackItemOfAnEarlierSystemOnlyAddsTheColor() throws {
    let item = UINavigationItem(title: "List")
    SystemBackTint.apply(to: item)
    let button = try #require(item.backBarButtonItem)
    #expect(button.tintColor == .systemBlue)
    #expect(button.title == "List")
    #expect(button.action == nil && button.menu == nil && item.backAction == nil)

    SystemBackTint.apply(to: item)
    #expect(item.backBarButtonItem === button)
    item.title = "Renamed"
    SystemBackTint.apply(to: item)
    #expect(item.backBarButtonItem?.title == "Renamed")
  }

  private func navigation(_ root: UIViewController) -> UINavigationController? {
    root as? UINavigationController ?? root.children.lazy.compactMap { navigation($0) }.first
  }

  private struct Pages: View {
    @State private var path = [1]

    var body: some View {
      NavigationStack(path: $path) {
        Text(verbatim: "List").navigationTitle("List").navigationBarTitleDisplayModeInline()
          .navigationDestination(for: Int.self) { _ in
            Text(verbatim: "Page").navigationTitle("Page").navigationBarTitleDisplayModeInline()
          }
      }
    }
  }
}
