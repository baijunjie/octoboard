import OctoboardClient
import SwiftUI

extension EnvironmentValues {
  @Entry var terminalShortcutToggle: Binding<Bool>?
  @Entry var shortcutsNeedKeyboardSpace = false
}

#if os(iOS)
  import SwiftTerm

  /// The modifiers belong only to this picker. Neither the text view nor SwiftTerm's keyboard input passes through it.
  struct TerminalShortcutBar: View {
    let stream: TerminalStream
    let shown: Binding<Bool>?
    let enabled: Bool
    let macHost: Bool
    @Environment(\.localizer) private var l
    @State private var modifiers: KittyKeyboardModifiers = []

    private var flags: KittyKeyboardFlags {
      (stream.engine as? TerminalSurface)?.shortcutMode.flags ?? []
    }

    var body: some View {
      HStack(spacing: 0) {
        Group {
          if shown == nil {
            shellKeys
          } else {
            ScrollView(.horizontal, showsIndicators: false) {
              keyRow(width: nil).padding(.horizontal, 6)
            }
            .scrollEdgeFade(.horizontal, showsIndicators: false)
          }
        }
        .disabled(!enabled)
        Divider().frame(height: 24)
        picker.disabled(!enabled)
        if let shown {
          Button {
            shown.wrappedValue = false
          } label: {
            CloseIcon(size: 20).frame(width: 44, height: 44).contentShape(Rectangle())
          }
          .accessibilityLabel(l.shared("common.close"))
          .accessibilityIdentifier("close-terminal-shortcuts")
        }
      }
      .font(.callout.monospaced().weight(.medium))
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .frame(height: touchTargetSide)
      .background(.bar)
      .environment(\.layoutDirection, .leftToRight)
      .onChange(of: flags.supportsSuper) { if !flags.supportsSuper { modifiers = [] } }
      .onChange(of: enabled) { if !enabled { modifiers = [] } }
    }

    // Fit a whole number of keys between the margins and snap by a key after each swipe.
    @ScaledMetric(relativeTo: .callout) private var keyWidth: CGFloat = 58
    @ScaledMetric(relativeTo: .callout) private var superWidth: CGFloat = 84

    private var shellKeys: some View {
      GeometryReader { proxy in
        let minimum = max(touchTargetSide, enabled && flags.supportsSuper && macHost ? superWidth : keyWidth)
        let count = max(1, Int((proxy.size.width + 4) / (minimum + 4)))
        let width = max(minimum, (proxy.size.width + 4) / CGFloat(count) - 4)
        ScrollView(.horizontal, showsIndicators: false) {
          keyRow(width: width).scrollTargetLayout()
        }
        .scrollTargetBehavior(.viewAligned(limitBehavior: .never))
        .scrollEdgeFade(.horizontal, showsIndicators: false)
        .id(count)
      }
      .padding(.horizontal, 6)
    }

    private func keyRow(width: CGFloat?) -> some View {
      HStack(spacing: 4) {
        modifier("Ctrl", .ctrl, width: width)
        modifier("Alt", .alt, width: width)
        modifier("Shift", .shift, width: width)
        if enabled && flags.supportsSuper {
          modifier(macHost ? "⌘ Super" : "Super", .super, width: width)
        }
        key("Esc", .escape, width: width)
        key("Tab", .tab, width: width)
        key("←", .left, width: width)
        key("↑", .up, width: width)
        key("↓", .down, width: width)
        key("→", .right, width: width)
      }
    }

    private func modifier(_ title: String, _ flag: KittyKeyboardModifiers, width: CGFloat?) -> some View {
      let selected = modifiers.contains(flag)
      return Button {
        modifiers.formSymmetricDifference(flag)
      } label: {
        cap(title, width: width, selected: selected)
      }
      .accessibilityLabel(Text(verbatim: flag == .ctrl ? l.app("terminal.key.control") : title))
      .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func key(_ title: String, _ key: TerminalShortcut, width: CGFloat?) -> some View {
      Button {
        send(key)
      } label: {
        cap(title, width: width)
      }
      .accessibilityLabel(l.app("terminal.key.\(key)"))
      .disabled(!shownKeys.canSend(key))
    }

    func cap(_ title: String, width: CGFloat?, selected: Bool = false) -> some View {
      Text(verbatim: title)
        .padding(.horizontal, width == nil ? 7 : 3)
        .frame(width: width)
        .frame(minWidth: 44, minHeight: 34)
        .foregroundStyle(selected ? AnyShapeStyle(.ink(on: .accentColor)) : AnyShapeStyle(Color.primary))
        .background(selected ? Color.accentColor : Color.secondary.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private var shownKeys: TerminalKeyItems.Shown { .init(modifiers: modifiers, flags: flags) }

    private var picker: some View {
      let shown = shownKeys
      return Menu {
        SteadyMenuItems(shown: shown, actions: send) { latest in
          TerminalKeyItems(shown: shown) { latest.value($0) }
        }
      } label: {
        LucideIcon.keyboard.actionIcon(size: 22).frame(width: 44, height: 44).contentShape(Rectangle())
      }
      // A menu above its button otherwise reverses the alphabet and the function keys.
      .menuOrder(.fixed)
      .accessibilityLabel(l.app("terminal.chooseKey"))
    }

    private func send(_ key: TerminalShortcut) {
      defer { modifiers = [] }
      guard enabled, stream.live, stream.phase == .open, stream.acceptsInput,
        let surface = stream.engine as? TerminalSurface, surface.window != nil, surface.isUserInteractionEnabled,
        let sequence = key.sequence(modifiers, flags: surface.engine.keyboardEnhancementFlags)
      else { return }
      stream.activate()
      // Keep SwiftTerm's application cursor mode and bidirectional left/right mapping for plain navigation.
      if modifiers.isEmpty && surface.engine.keyboardEnhancementFlags.isEmpty {
        switch key {
        case .left: return surface.engine.sendKeyLeft()
        case .right: return surface.engine.sendKeyRight()
        case .up: return surface.engine.sendKeyUp()
        case .down: return surface.engine.sendKeyDown()
        case .home: return surface.engine.sendKeyHome()
        case .end: return surface.engine.sendKeyEnd()
        default: break
        }
      }
      stream.typed(Data(sequence.utf8))
    }
  }

  /// The keys the picker offers.
  private struct TerminalKeyItems: View {
    /// The characters follow Shift, and the modifiers and the terminal's keyboard mode decide which keys can be sent.
    struct Shown: Equatable {
      var modifiers: KittyKeyboardModifiers
      var flags: KittyKeyboardFlags

      func canSend(_ key: TerminalShortcut) -> Bool { key.sequence(modifiers, flags: flags) != nil }
    }

    let shown: Shown
    let send: (TerminalShortcut) -> Void

    private var shift: Bool { shown.modifiers.contains(.shift) }

    var body: some View {
      characters("A–M", "abcdefghijklm")
      characters("N–Z", "nopqrstuvwxyz")
      characters(shift ? "! @ #" : "0–9", "1234567890")
      characters(shift ? "~ + ?" : "- = /", "`-=[]\\;',./")
      Menu("F1–F12") {
        ForEach(1...12, id: \.self) { number in
          choice("F\(number)", .function(number))
        }
      }
      Section {
        choice("Space", .character(" "))
        choice("Home", .home)
        choice("End", .end)
        choice("Page Up", .pageUp)
        choice("Page Down", .pageDown)
        choice("Insert", .insert)
        choice("Delete", .delete)
      }
    }

    private func characters(_ title: String, _ values: String) -> some View {
      Menu {
        ForEach(Array(values), id: \.self) { value in
          choice(String(TerminalShortcut.printed(value, shift: shift)), .character(value))
        }
      } label: {
        Text(verbatim: title)
      }
    }

    private func choice(_ label: String, _ key: TerminalShortcut) -> some View {
      Button {
        send(key)
      } label: {
        Text(verbatim: label)
      }
      .disabled(!shown.canSend(key))
    }
  }
#endif
