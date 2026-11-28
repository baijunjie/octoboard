import SwiftUI
import Testing
import UIKit

@testable import OctoboardClient
@testable import OctoboardFeatures

/// A key of the terminal's shortcut bar, in the dark appearance under a colored accent: its letter is in the label
/// color until the key is latched, and then black on the accent the key fills with.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct TerminalShortcutBarTests {
  private let side: CGFloat = 160

  @Test func anUnlatchedKeysLetterIsNotTheAccent() async {
    let host = key(latched: false)
    var shown = (light: 0, purple: 0)
    await eventually {
      guard let picture = Picture(await drawn(host.window)) else { return false }
      let all = CGRect(x: 0, y: 0, width: side, height: side)
      shown = (picture.count(in: all, where: Picture.isLight), picture.count(in: all, where: Picture.isPurple))
      return shown.light + shown.purple > 0
    }
    // The page and the key are dark, so the light pixels are the letter's.
    #expect(shown.light > 0 && shown.purple == 0, "\(shown)")
  }

  @Test func aLatchedKeysLetterIsBlackOnTheAccent() async {
    let host = key(latched: true)
    var shown = (light: 0, dark: 0)
    await eventually {
      guard let picture = Picture(await drawn(host.window)) else { return false }
      let cap = picture.bounds(where: Picture.isPurple)
      guard cap.width >= 44, cap.height >= 34 else { return false }
      // Clear of the rounded corners.
      let middle = cap.insetBy(dx: 8, dy: 8)
      shown = (picture.count(in: middle, where: Picture.isLight), picture.count(in: middle, where: Picture.isDark))
      return true
    }
    #expect(shown.dark > 0 && shown.light == 0, "\(shown)")
  }

  /// A key as the bar draws it, in a button, whose tint a hierarchical style in the label would take.
  private func key(latched: Bool) -> HostedView {
    var settings = ClientSettingsStore(storage: MemoryStorage()).settings
    settings.theme = .dark
    settings.accent = .purple
    let bar = TerminalShortcutBar(
      stream: TerminalStream(target: "s1", open: { _, _ in throw CancellationError() }), shown: nil, enabled: true,
      macHost: false)
    let button = Button {
    } label: {
      bar.cap("MMM", width: nil, selected: latched)
    }
    let host = HostedView(button.modifier(AppAppearance(settings: settings)), side: side)
    host.window.overrideUserInterfaceStyle = .dark
    return host
  }
}
