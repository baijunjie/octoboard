import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// The primary button's label is black or white, whichever can be read on its fill: the system draws it white whatever
/// the tint, and some fills are light.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct PrimaryButtonStyleTests {
  @Test func theDrawnLabelFollowsTheFillAsTheAppearanceAndTheAccentChange() async {
    let store = ClientSettingsStore(storage: MemoryStorage())
    let host = HostedView(Accented(store: store), side: side)
    func show(_ theme: ClientSettings.Theme, _ accent: ClientSettings.Accent) {
      host.window.overrideUserInterfaceStyle = theme == .dark ? .dark : .light
      store.settings.theme = theme
      store.settings.accent = accent
    }

    show(.dark, .red)
    var shown = await label(in: host, page: Picture.isDark, fill: Picture.isRed) { $0.dark > 0 && $0.light == 0 }
    #expect(shown.dark > 0 && shown.light == 0, "\(shown)")

    show(.light, .red)
    shown = await label(in: host, page: Picture.isLight, fill: Picture.isRed) { $0.light > 0 && $0.dark == 0 }
    #expect(shown.light > 0 && shown.dark == 0, "\(shown)")

    // Black fills with black in the light appearance and with white in the dark one.
    show(.light, .black)
    shown = await label(in: host, page: Picture.isLight, fill: Picture.isDark) { $0.light > 0 }
    #expect(shown.light > 0, "\(shown)")

    show(.dark, .black)
    shown = await label(in: host, page: Picture.isDark, fill: Picture.isLight) { $0.dark > 0 }
    #expect(shown.dark > 0, "\(shown)")
  }

  @Test(arguments: [ClientSettings.Theme.light, .dark])
  func aDisabledButtonLooksAsTheSystemsDoes(theme: ClientSettings.Theme) async throws {
    let store = ClientSettingsStore(storage: MemoryStorage())
    store.settings.theme = theme
    let ours = HostedView(Accented(store: store).disabled(true), side: side)
    let system = HostedView(Accented(store: store, system: true).disabled(true), side: side)
    for host in [ours, system] {
      host.window.overrideUserInterfaceStyle = theme == .dark ? .dark : .light
      await eventually { await picture(of: host)?.ink.isEmpty == false }
    }
    let shown = try #require(await picture(of: ours))
    let expected = try #require(await picture(of: system))
    #expect(shown.matches(expected, in: CGRect(x: 0, y: 0, width: side, height: side)))
  }

  @Test func aDestructiveButtonWithoutAFillOfItsOwnIsRed() async {
    let store = ClientSettingsStore(storage: MemoryStorage())
    store.settings.accent = .green
    store.settings.theme = .light
    let host = HostedView(Accented(store: store, role: .destructive), side: side)
    let shown = await label(in: host, page: Picture.isLight, fill: Picture.isRed) { $0.dark > 0 }
    // Black contrasts more with the system's red, in the light appearance too.
    #expect(shown.dark > 0 && shown.light == 0, "\(shown)")
  }

  private let side: CGFloat = 240

  private func picture(of host: HostedView) async -> Picture? {
    Picture(await drawn(host.window))
  }

  /// Waits until the button is drawn on a page of `page` with `fill` over most of its middle and the light and the dark
  /// pixels there, clear of the capsule's rounded ends and of its edges, are as `expected`; gives their last counts.
  private func label(
    in host: HostedView, page: (UInt32) -> Bool, fill: (UInt32) -> Bool, expected: ((light: Int, dark: Int)) -> Bool
  ) async -> (light: Int, dark: Int) {
    var label = (light: 0, dark: 0)
    await eventually {
      guard let picture = await picture(of: host) else { return false }
      let button = picture.ink
      guard picture.count(in: CGRect(x: 0, y: 0, width: 1, height: 1), where: page) == 1, button.height > 12,
        button.width > button.height
      else { return false }
      let middle = button.insetBy(dx: button.height / 2, dy: 6)
      guard picture.count(in: middle, where: fill) > Int(middle.width * middle.height) / 2 else { return false }
      label = (picture.count(in: middle, where: Picture.isLight), picture.count(in: middle, where: Picture.isDark))
      return expected(label)
    }
    return label
  }
}

/// A button under the app's accent, as the app hands it down: the primary one, or the system's prominent one.
private struct Accented: View {
  let store: ClientSettingsStore
  var system = false
  var role: ButtonRole?

  var body: some View {
    Group {
      if system {
        button.buttonStyle(.borderedProminent)
      } else {
        button.buttonStyle(.primary)
      }
    }
    .controlSize(.large)
    .modifier(AppAppearance(settings: store.settings))
  }

  private var button: some View {
    Button(role: role) {
    } label: {
      Text(verbatim: "MMMMMMMM")
    }
  }
}
