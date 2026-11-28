import SwiftUI

/// A short tag beside a name (an account's plan, This machine only, a scheduled task's Off, a change's status): one line
/// in a capsule that neither wraps nor shrinks, so a long name gives way to it. The app's one badge.
///
/// Ordinary tags use primary text and icons inside a thin separator outline.
/// With a `tint`, a state that calls for attention (a queued message Refused, the one being edited, a deleted working
/// folder): its text and a light capsule in that colour. `bordered` draws an outlined capsule instead of a filled one,
/// for a tag in a row whose fills already say something (a quota account's plan and warnings).
///
/// A tag about a title that may wrap goes in a `BadgedTitle`, which draws the same capsule after the title's last word.
struct SoftBadge: View {
  static let compactPadding: CGFloat = 6

  enum Style { case soft, bordered }
  enum Size {
    case compact, regular

    var font: Font { self == .regular ? .subheadline : .caption }
  }

  let text: String
  var tint: Color?
  var style: Style
  var size: Size
  /// A small spinner before the text, for a state under way (a scheduled task Running); hidden from VoiceOver, which
  /// reads the text.
  var spinner: Bool
  var icon: LucideIcon?

  init(
    _ text: String, tint: Color? = nil, style: Style = .soft, size: Size = .compact, spinner: Bool = false,
    icon: LucideIcon? = nil
  ) {
    self.text = text
    self.tint = tint
    self.style = style
    self.size = size
    self.spinner = spinner
    self.icon = icon
  }

  var body: some View {
    let foreground: Color = tint ?? (style == .soft ? .primary : .secondary)
    HStack(spacing: 4) {
      if spinner { LoadingIndicator.inline(size: 12, tint: foreground).accessibilityHidden(true) }
      if let icon { icon.view(size: 12).accessibilityHidden(true) }
      Text(verbatim: text)
    }
    .font(size.font)
    .foregroundStyle(foreground)
    .lineLimit(1)
    .padding(.horizontal, size == .regular ? 12 : Self.compactPadding)
    .padding(.vertical, size == .regular ? 5 : 0)
    .frame(minHeight: size == .regular ? 28 : nil)
    .background {
      switch style {
      case .soft:
        Self.backing(Capsule(), tint: tint)
      case .bordered:
        Capsule().strokeBorder((tint ?? .secondary).opacity(0.5), lineWidth: 1)
      }
    }
    .fixedSize()
  }

  /// The light fill of a `tint`, or the outline of a tag without one, in `shape`; `BadgedTitle` draws its tag with it
  /// too.
  @ViewBuilder
  static func backing(_ shape: some InsettableShape, tint: Color?) -> some View {
    if let tint {
      shape.fill(tint.opacity(0.12))
    } else {
      shape.strokeBorder(.separator, lineWidth: 0.5)
    }
  }
}
