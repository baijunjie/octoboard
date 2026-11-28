import SwiftUI

/// A short tag beside a name (an account's plan, This machine only, a scheduled task's Off, a change's status): one line
/// in a capsule that neither wraps nor shrinks, so a long name gives way to it. The app's one badge.
///
/// With a `tint`, a state that calls for attention (a queued message Refused, the one being edited, a deleted working
/// folder): its text and a light capsule in that colour. `bordered` draws an outlined capsule instead of a filled one,
/// for a tag in a row whose fills already say something (a quota account's plan and warnings).
struct SoftBadge: View {
  enum Style { case soft, bordered }

  let text: String
  var tint: Color?
  var style: Style
  /// A small spinner before the text, for a state under way (a scheduled task Running); hidden from VoiceOver, which
  /// reads the text.
  var spinner: Bool

  init(_ text: String, tint: Color? = nil, style: Style = .soft, spinner: Bool = false) {
    self.text = text
    self.tint = tint
    self.style = style
    self.spinner = spinner
  }

  var body: some View {
    HStack(spacing: 4) {
      if spinner { ProgressView().controlSize(.mini).accessibilityHidden(true) }
      Text(verbatim: text)
    }
    .font(.caption)
    .foregroundStyle(tint.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.secondary))
    .lineLimit(1)
    .padding(.horizontal, 6)
    .background {
      switch style {
      case .soft:
        Capsule().fill(tint.map { AnyShapeStyle($0.opacity(0.12)) } ?? AnyShapeStyle(.quaternary))
      case .bordered:
        Capsule().strokeBorder((tint ?? .secondary).opacity(0.5), lineWidth: 1)
      }
    }
    .fixedSize()
  }
}
