import OctoboardClient
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A switch that is on fills with the accent. Its knob is white, so Black's white in the dark appearance gives way to
/// the system's green. What is presented over the page has the accent too.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct LocalAppearanceSettingsTests {
  @Test(arguments: ClientSettings.Accent.allCases, [ColorScheme.light, .dark])
  func onlyBlackInTheDarkAppearanceFillsASwitchWithGreen(accent: ClientSettings.Accent, scheme: ColorScheme) {
    let expected = accent == .black && scheme == .dark ? Color.green : accent.color(in: scheme)
    #expect(accent.switchColor(in: scheme) == expected)
  }

  @Test(arguments: [false, true])
  func aSwitchFollowsTheAccentUnderTheAppAppearance(inSheet: Bool) async {
    let store = ClientSettingsStore(storage: MemoryStorage())
    store.settings.theme = .dark
    store.settings.accent = .blue
    let host = HostedView(Switched(store: store, inSheet: inSheet), side: side)
    host.window.overrideUserInterfaceStyle = .dark

    // On a dark page the light pixels are the knob's.
    var shown = await counts(in: host, fill: Picture.isBlue) { $0.fill > 300 && $0.light > 300 }
    #expect(shown.fill > 300 && shown.light > 300, "\(shown)")

    store.settings.accent = .black
    shown = await counts(in: host, fill: Picture.isGreen) { $0.fill > 300 && $0.light > 300 }
    #expect(shown.fill > 300 && shown.light > 300, "\(shown)")

    // What lies behind a sheet may be dark in the light appearance too.
    guard !inSheet else { return }
    host.window.overrideUserInterfaceStyle = .light
    store.settings.theme = .light
    shown = await counts(in: host, fill: Picture.isDark) {
      $0.fill > 300 && $0.fill < Int(side * side) / 2 && $0.green == 0
    }
    #expect(shown.fill > 300 && shown.fill < Int(side * side) / 2 && shown.green == 0, "\(shown)")
  }

  @Test(arguments: [false, true])
  func theAccentColorIsTheAppsInWhatIsPresented(cover: Bool) async {
    let store = ClientSettingsStore(storage: MemoryStorage())
    store.settings.theme = .light
    store.settings.accent = .purple
    let host = HostedView(Presented(store: store, cover: cover), side: side)

    // Most of the square of 100 points a side; the system's blue is not purple.
    let shown = await counts(in: host, fill: Picture.isPurple) { $0.fill > 5000 }
    #expect(shown.fill > 5000, "\(shown)")
  }

  private let side: CGFloat = 400

  /// Waits until the window's pixels are as `expected`; gives their last counts.
  private func counts(
    in host: HostedView, fill: (UInt32) -> Bool, expected: ((fill: Int, light: Int, green: Int)) -> Bool
  ) async -> (fill: Int, light: Int, green: Int) {
    var counts = (fill: 0, light: 0, green: 0)
    await eventually {
      guard let picture = Picture(await drawn(host.window)) else { return false }
      let all = CGRect(x: 0, y: 0, width: side, height: side)
      counts = (
        picture.count(in: all, where: fill), picture.count(in: all, where: Picture.isLight),
        picture.count(in: all, where: Picture.isGreen)
      )
      return expected(counts)
    }
    return counts
  }
}

/// A switch that is on under the app's appearance, on the page or in one of the app's sheets over it.
private struct Switched: View {
  let store: ClientSettingsStore
  let inSheet: Bool

  var body: some View {
    Group {
      if inSheet {
        Color.clear.toastSheet(isPresented: .constant(true)) { toggle }
      } else {
        toggle
      }
    }
    .modifier(AppAppearance(settings: store.settings))
  }

  private var toggle: some View {
    Toggle(isOn: .constant(true)) { EmptyView() }.labelsHidden()
  }
}

/// A square of `Color.accentColor` in one of the app's sheets, or in a cover whose content asks for the accent.
private struct Presented: View {
  let store: ClientSettingsStore
  let cover: Bool

  var body: some View {
    Group {
      if cover {
        Color.clear.fullScreenCover(isPresented: .constant(true)) { square.appAccent() }
      } else {
        Color.clear.toastSheet(isPresented: .constant(true)) { square }
      }
    }
    .modifier(AppAppearance(settings: store.settings))
  }

  private var square: some View {
    Color.accentColor.frame(width: 100, height: 100)
  }
}
