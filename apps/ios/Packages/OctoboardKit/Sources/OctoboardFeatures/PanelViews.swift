import OctoboardClient
import SwiftUI

extension PanelKind {
  /// The toggle's icon, the same whatever the state.
  var symbol: LucideIcon {
    switch self {
    case .report: .fileText
    case .terminal: .squareTerminal
    case .files: .folderClosed
    case .processes: .squareActivity
    }
  }

  var nameKey: String { "panel.\(rawValue).name" }
  var showKey: String { "titleBar.\(rawValue).show" }
  var hideKey: String { "titleBar.\(rawValue).hide" }
}

/// A session's More menu lists the panels by name, including panels skipped by swipes, and checks the one on screen.
/// Choosing the checked one closes it.
struct PanelMenu: View {
  var offered: [PanelKind]
  var activePanel: PanelKind? = nil
  var open: (PanelKind) -> Void
  var inCapsule = false
  @Environment(\.localizer) private var l

  private struct ShownPanels: Equatable {
    var offered: [PanelKind]
    var active: PanelKind?
    var language: String
  }

  var body: some View {
    if !offered.isEmpty {
      Menu {
        let shown = ShownPanels(offered: offered, active: activePanel, language: l.language)
        SteadyMenuItems(shown: shown, actions: open) { latest in
          ForEach(shown.offered, id: \.self) { kind in
            // The checkmark, which VoiceOver reads as the selection, is all that tells the panel on screen apart.
            Toggle(isOn: Binding(get: { shown.active == kind }, set: { _ in latest.value(kind) })) {
              Label(l.shared(kind.nameKey), lucide: kind.symbol)
            }
            .toggleStyle(.automatic)
            .menuActionDismissBehavior(.enabled)
          }
        }
      } label: {
        if inCapsule {
          // The native dismissal snapshot stays at its original position. The moving capsule draws the glyph.
          Color.clear.frame(width: 20, height: 20).touchTarget()
        } else {
          LucideIcon.ellipsisVertical.actionIcon().touchTarget()
        }
      }
      .accessibilityLabel(l.app("common.more"))
    }
  }
}

/// The top bar's panel toggles: one per kind the owner offers, its label saying what pressing it will do, drawn
/// pressed while its panel is on screen.
struct PanelToggles: View {
  var offered: [PanelKind]
  var activePanel: PanelKind?
  var toggle: (PanelKind) -> Void
  var reportCount = 0
  var buttonSide: CGFloat? = nil
  /// Holds VoiceOver focus on the button of the panel it names.
  var focus: AccessibilityFocusState<PanelKind?>.Binding? = nil
  @Environment(\.localizer) private var l

  var body: some View {
    ForEach(offered, id: \.self) { kind in
      let on = activePanel == kind
      let count = kind == .report ? reportCount : 0
      let button = Button {
        toggle(kind)
      } label: {
        kind.symbol.actionIcon()
          .frame(width: 30, height: 30)
          .background(on ? Color.accentColor.opacity(0.18) : .clear, in: RoundedRectangle(cornerRadius: 7))
          .overlay(alignment: .topTrailing) {
            if count > 0 { ToolbarCountBadge(tone: .warning, count: count).offset(x: 3, y: -3) }
          }
          .padding(4)
          .drawingGroup()
          .padding(-4)
          .frame(width: buttonSide, height: buttonSide)
          .touchTarget()
      }
      // The name says what pressing does, so the state is not told again as a selection.
      .accessibilityLabel(
        count > 0
          ? l.shared(on ? "titleBar.report.hideNew" : "titleBar.report.showNew", count)
          : l.shared(on ? kind.hideKey : kind.showKey))
      if let focus { button.accessibilityFocused(focus, equals: kind) } else { button }
    }
  }
}

extension EnvironmentValues {
  /// Asks for VoiceOver focus on the button that shows a panel. The system tells no one what was asked while VoiceOver
  /// is off, so a test puts its own here, as with `announce`.
  @Entry var requestPanelFocus: @MainActor (AccessibilityFocusState<PanelKind?>.Binding, PanelKind) -> Void = {
    $0.wrappedValue = $1
  }
}

/// Moves VoiceOver focus from the button with which a panel hid itself, which leaves with the panel, to the button that
/// shows it again, once the session's bar has unfolded that.
struct PanelFocusHandoff: ViewModifier {
  @Binding var hidden: PanelKind?
  var togglesShown: Bool
  var focus: AccessibilityFocusState<PanelKind?>.Binding
  var menu: (@MainActor () -> Void)? = nil
  @Environment(\.requestPanelFocus) private var requestFocus

  func body(content: Content) -> some View {
    // A task starts after the update that brings the buttons out of hiding, when they can take focus.
    content.task(id: togglesShown || menu != nil ? hidden : nil) {
      guard let kind = hidden, togglesShown || menu != nil else { return }
      hidden = nil
      if togglesShown { requestFocus(focus, kind) } else { menu?() }
    }
  }
}
