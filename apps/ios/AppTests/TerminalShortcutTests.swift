import Testing
import UIKit

@testable import OctoboardFeatures

@Suite struct TerminalShortcutTests {
  @MainActor @Test func directInputHasNoKeyboardAccessory() {
    let surface = TerminalSurface(frame: .zero)
    #expect(surface.engine.inputAccessoryView == nil)
  }

  @Test func legacyKeys() {
    #expect(TerminalShortcut.character("c").sequence([.ctrl]) == "\u{03}")
    #expect(TerminalShortcut.character("x").sequence([.ctrl, .alt]) == "\u{1b}\u{18}")
    #expect(TerminalShortcut.character("1").sequence([.shift]) == "!")
    #expect(TerminalShortcut.character("/").sequence([.ctrl, .shift]) == "\u{7f}")
    #expect(TerminalShortcut.character("0").sequence([.ctrl]) == nil)
    #expect(TerminalShortcut.tab.sequence([.shift]) == "\u{1b}[Z")
    #expect(TerminalShortcut.up.sequence([.ctrl, .alt, .shift]) == "\u{1b}[1;8A")
    #expect(TerminalShortcut.function(1).sequence([]) == "\u{1b}OP")
    #expect(TerminalShortcut.function(12).sequence([.ctrl]) == "\u{1b}[24;5~")
    #expect(TerminalShortcut.insert.sequence([.alt]) == "\u{1b}[2;3~")
    #expect(TerminalShortcut.pageDown.sequence([]) == "\u{1b}[6~")
  }

  @MainActor @Test func followsLiveKeyboardMode() {
    let surface = TerminalSurface(frame: .zero)
    func feed(_ text: String) { surface.feed(Data(text.utf8), settled: false) }
    #expect(!surface.shortcutMode.flags.supportsSuper)
    feed("\u{1b}[>1u")
    #expect(surface.shortcutMode.flags.supportsSuper)
    feed("\u{1b}[<u")
    #expect(!surface.shortcutMode.flags.supportsSuper)
    feed("\u{1b}[>8u")
    #expect(surface.shortcutMode.flags.supportsSuper)
    feed("\u{1b}c")
    #expect(!surface.shortcutMode.flags.supportsSuper)
  }

  @Test func superRequiresEnhancedEncoding() {
    let c = TerminalShortcut.character("c")
    #expect(c.sequence([.super]) == nil)
    #expect(TerminalShortcut.left.sequence([.super], flags: [.reportEvents]) == nil)
    #expect(c.sequence([.super], flags: [.disambiguate]) == "\u{1b}[99;9u")
    #expect(c.sequence([.super], flags: [.reportAllKeys, .reportText]) == "\u{1b}[99;9u")
    #expect(
      c.sequence([.super, .ctrl, .alt, .shift], flags: [.disambiguate, .reportEvents])
        == "\u{1b}[99;16u\u{1b}[99;16:3u")
  }

  @Test func enhancedKeys() {
    #expect(TerminalShortcut.tab.sequence([.ctrl], flags: [.disambiguate]) == "\u{1b}[9;5u")
    #expect(
      TerminalShortcut.character("c").sequence([.ctrl, .shift], flags: [.disambiguate, .reportEvents])
        == "\u{1b}[99;6u\u{1b}[99;6:3u")
    #expect(TerminalShortcut.function(3).sequence([], flags: [.disambiguate]) == "\u{1b}[13~")
  }
}
