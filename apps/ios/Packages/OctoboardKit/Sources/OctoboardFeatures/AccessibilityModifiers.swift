import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension View {
  /// Grows the area a finger reaches to at least 44 by 44 pt around what is drawn, without taking more room in the
  /// layout or changing the drawing (`docs/conventions/ui-accessibility.md`, "Pointer target size"). Put it on a
  /// button's label, or on a control that has no label of its own, so the control's hit test takes the larger shape.
  func touchTarget() -> some View {
    modifier(TouchTarget())
  }

  /// Names a text field for VoiceOver with its label (`docs/conventions/ui-accessibility.md`, "Names, roles and
  /// states"): SwiftUI on iOS gives a field no name of its own, neither its title nor the label it is given, only its
  /// placeholder, which goes once it holds text. Every `TextField` and `SecureField` takes one.
  func fieldName(_ name: String) -> some View {
    accessibilityLabel(Text(verbatim: name))
  }

  /// Tells VoiceOver whether the region this control shows or hides is shown, as its value ("Expanded" /
  /// "Collapsed"): the one way every disclosure in the app says it, never as a selection.
  func accessibilityExpanded(_ expanded: Bool) -> some View {
    modifier(ExpandedState(expanded: expanded))
  }
}

/// The 44 pt side of a touch target.
let touchTargetSide: CGFloat = 44

private struct TouchTarget: ViewModifier {
  @State private var size: CGSize = .zero

  func body(content: Content) -> some View {
    let horizontal = max(0, (touchTargetSide - size.width) / 2)
    let vertical = max(0, (touchTargetSide - size.height) / 2)
    content
      .onGeometryChange(for: CGSize.self, of: \.size) { size = $0 }
      // Out by the reach, take the shape there, then back in by the same: the layout keeps the drawing's size while
      // the hit test answers over the whole 44 pt.
      .padding(.horizontal, horizontal)
      .padding(.vertical, vertical)
      .contentShape(Rectangle())
      .padding(.horizontal, -horizontal)
      .padding(.vertical, -vertical)
  }
}

private struct ExpandedState: ViewModifier {
  var expanded: Bool
  @Environment(\.localizer) private var l

  func body(content: Content) -> some View {
    content.accessibilityValue(Text(verbatim: l.app(expanded ? "accessibility.expanded" : "accessibility.collapsed")))
  }
}

/// The chevron of a disclosure: forward while folded, down while open, switched rather than turned, since a forward
/// chevron mirrored for a right-to-left language and turned a quarter would point up. VoiceOver hears the state from
/// `accessibilityExpanded(_:)` on the control, so the glyph is hidden.
struct DisclosureChevron: View {
  var expanded: Bool
  var font: Font = .caption.weight(.semibold)

  var body: some View {
    Image(systemName: expanded ? "chevron.down" : "chevron.forward")
      .font(font)
      .foregroundStyle(.secondary)
      .accessibilityHidden(true)
  }
}

/// Where VoiceOver focus goes as the narrow layout's overlay opens and closes: into the overlay that opened (its
/// `entry`), and back to the top bar's button that toggles the overlay that closed, the More menu for a panel there.
enum PaneFocus: Hashable {
  case entry
  case sidebarToggle
  case panelMenu
}

extension EnvironmentValues {
  /// The narrow layout's VoiceOver focus over its overlays; nil in the wide layout, whose panes are never modal.
  @Entry var paneFocus: AccessibilityFocusState<PaneFocus?>.Binding? = nil
}

extension View {
  /// Binds this element to `target` of the narrow layout's overlay focus (`PaneFocus`); does nothing in the wide
  /// layout. An `entry` takes VoiceOver focus as it appears, which is as its overlay opens.
  func paneFocus(_ target: PaneFocus) -> some View {
    modifier(PaneFocusTarget(target: target))
  }
}

private struct PaneFocusTarget: ViewModifier {
  var target: PaneFocus
  @Environment(\.paneFocus) private var focus

  func body(content: Content) -> some View {
    if let focus {
      content
        .accessibilityFocused(focus, equals: target)
        .onAppear {
          guard target == .entry else { return }
          // Once the overlay is in the hierarchy VoiceOver reads, not in the update that inserts it.
          DispatchQueue.main.async { focus.wrappedValue = .entry }
        }
    } else {
      content
    }
  }
}

extension View {
  /// Has VoiceOver say `text` as this view appears: for a state that covers what the user was reading without their
  /// asking (a connection lost or being restored), which nothing else would tell them. Not for a row of a lazy list (a
  /// `List` or `Form`): the row appears again each time it is scrolled back into view, and says it again; announce a
  /// change of state where it happens instead (`onChange`). The exception is a row that cannot be scrolled away, such
  /// as the one line a search that matched nothing leaves under its field.
  func announcedOnAppear(_ text: String) -> some View {
    onAppear { AccessibilityNotification.Announcement(text).post() }
  }
}

/// Tells VoiceOver the screen's layout changed, so focus left on an element that went away moves to one still on
/// screen rather than being lost.
@MainActor
func postLayoutChanged() {
  #if canImport(UIKit)
    UIAccessibility.post(notification: .layoutChanged, argument: nil)
  #endif
}

/// A menu item that may be disabled for a reason: while it is, the reason shows under its title as the item's
/// secondary text, so everyone reads why, not only VoiceOver (`docs/conventions/ui-standard.md`, "Buttons").
struct ReasonedMenuButton: View {
  var title: String
  var systemImage: String
  var role: ButtonRole?
  /// Why the item is disabled; nil while it is enabled, empty for an item disabled with no words for why.
  var reason: String?
  var action: () -> Void

  var body: some View {
    Button(role: role, action: action) {
      Label {
        Text(verbatim: title)
        if let reason, !reason.isEmpty { Text(verbatim: reason) }
      } icon: {
        Image(systemName: systemImage)
      }
    }
    .disabled(reason != nil)
  }
}

/// `animation`, or none while Reduce Motion is on: for an animation started where the environment's
/// `accessibilityReduceMotion` is not at hand (a free function, a scroll started from a callback).
@MainActor
func motion(_ animation: Animation = .default) -> Animation? {
  #if canImport(UIKit)
    UIAccessibility.isReduceMotionEnabled ? nil : animation
  #else
    animation
  #endif
}
