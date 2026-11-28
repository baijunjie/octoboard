import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension View {
  /// Grows the area a finger reaches to at least 44 by 44 pt around what is drawn, without taking more room in the
  /// layout or changing the drawing (`docs/standards/ui-accessibility.md`, "Pointer target size"). Put it on a
  /// button's label, or on a control that has no label of its own, so the control's hit test takes the larger shape.
  func touchTarget() -> some View {
    modifier(TouchTarget())
  }

  /// `touchTarget()` for a control with something to tap or select close to it: the area goes past what is drawn by at
  /// most `reach`, first below it and then, for what the 44 pt still need, above it.
  func touchTarget(_ reach: TouchReach) -> some View {
    modifier(TouchTarget(reach: reach))
  }

  /// Names a text field for VoiceOver with its label (`docs/standards/ui-accessibility.md`, "Names, roles and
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

/// A trailing list action reserves its own hit area so adjacent buttons never share a tap.
struct ListActionIcon: View {
  private let icon: Image

  static var more: Self { Self(icon: Image(systemName: "ellipsis.circle")) }

  private init(icon: Image) { self.icon = icon }

  init(lucide: LucideIcon) { icon = Image(lucide: lucide) }

  var body: some View {
    icon
      .foregroundStyle(.tint)
      .frame(minWidth: touchTargetSide, minHeight: touchTargetSide)
      .contentShape(Rectangle())
  }
}

/// The most a control's tap area goes past its drawing, over what takes no taps there. Where both are short of the
/// 44 pt, the area is smaller.
struct TouchReach: Equatable {
  var above: CGFloat = .infinity
  var below: CGFloat
}

private struct TouchTarget: ViewModifier {
  /// Nil for as much under the drawing as above it.
  var reach: TouchReach?
  @State private var size: CGSize = .zero

  func body(content: Content) -> some View {
    let horizontal = max(0, (touchTargetSide - size.width) / 2)
    let missing = max(0, touchTargetSide - size.height)
    let bottom = min(missing, reach?.below ?? missing / 2)
    let top = min(missing - bottom, reach?.above ?? .infinity)
    content
      .onGeometryChange(for: CGSize.self, of: \.size) { size = $0 }
      // Out by the reach, take the shape there, then back in by the same: the layout keeps the drawing's size while
      // the hit test answers over the whole 44 pt.
      .padding(.horizontal, horizontal)
      .padding(.top, top)
      .padding(.bottom, bottom)
      .contentShape(Rectangle())
      .padding(.horizontal, -horizontal)
      .padding(.top, -top)
      .padding(.bottom, -bottom)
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
  nonisolated static let defaultSize: CGFloat = 14

  var expanded: Bool
  var size: CGFloat = Self.defaultSize

  var body: some View {
    (expanded ? LucideIcon.chevronDown : .chevronRight).view(size: size)
      .flipsForRightToLeftLayoutDirection(true)
      .foregroundStyle(Color.secondary)
      .accessibilityHidden(true)
  }
}

extension EnvironmentValues {
  /// Has VoiceOver say a text. The system tells no one what was posted while VoiceOver is off, so a view whose
  /// announcements a test reads posts them through here, where the test puts its own.
  @Entry var announce: @MainActor (String) -> Void = { AccessibilityNotification.Announcement($0).post() }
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
/// secondary text, so everyone reads why, not only VoiceOver (`docs/standards/ui.md`, "Buttons").
struct ReasonedMenuButton: View {
  var title: String
  private let icon: Image
  var role: ButtonRole?
  /// Why the item is disabled; nil while it is enabled, empty for an item disabled with no words for why.
  var reason: String?
  var action: () -> Void

  init(title: String, systemImage: String, role: ButtonRole? = nil, reason: String?, action: @escaping () -> Void) {
    self.title = title
    icon = Image(systemName: systemImage)
    self.role = role
    self.reason = reason
    self.action = action
  }

  init(title: String, lucide: LucideIcon, role: ButtonRole? = nil, reason: String?, action: @escaping () -> Void) {
    self.title = title
    icon = Image(lucide: lucide)
    self.role = role
    self.reason = reason
    self.action = action
  }

  var body: some View {
    if role == .destructive {
      button.tint(.red)
    } else {
      button
    }
  }

  private var button: some View {
    // The texts and the icon side by side: a menu shows a second text as the item's subtitle only there, and drops one
    // inside a `Label`'s title.
    Button(role: role, action: action) {
      Text(verbatim: title)
      if let reason, !reason.isEmpty { Text(verbatim: reason) }
      icon
    }
    .disabled(reason != nil)
    .accessibilityLabel(Text(verbatim: [title, reason ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")))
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
