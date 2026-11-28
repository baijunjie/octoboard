import OctoboardClient
import SwiftUI

/// Keep the copy action fixed beside the content, including when it scrolls. A separate name identifies
/// the text for VoiceOver when the surrounding disclosure or section already displays its label.
struct CopyBox<Content: View>: View {
  let text: String
  var label: String?
  var copyName: String?
  var firstLineFont: Font = .footnote
  var scrolls = true
  @ViewBuilder var content: Content
  @State private var firstLineSide = touchTargetSide
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    let clearance = max(touchTargetSide, firstLineSide)
    VStack(alignment: .leading, spacing: 4) {
      if let label {
        InlineMarkdownText(label).font(.caption.weight(.medium)).foregroundStyle(.secondary)
      }
      content
        .frame(maxWidth: .infinity, alignment: .leading)
        // Leave room at the end of the scrollable content without insetting the viewport or its indicators.
        .contentMargins(.trailing, scrolls ? clearance : nil, for: .scrollContent)
        .contentMargins(.top, scrolls ? firstLineSide : nil, for: .scrollIndicators)
        .padding(.trailing, scrolls ? 0 : clearance)
        .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(alignment: .topTrailing) {
          // Center the glyph in a square as tall as the padded first line. Its larger hit area
          // stays independent of both visible insets.
          Text(verbatim: " ")
            .font(firstLineFont)
            .hidden()
            .padding(.vertical, copyBoxInset)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { firstLineSide = $0 }
            .frame(width: firstLineSide)
            .overlay { copyButton }
        }
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator, lineWidth: 0.5).allowsHitTesting(false))
    }
  }

  private var copyButton: some View {
    Button {
      copyToPasteboard(text)
      toasts?.success(kind: "copied", l.shared("common.copied"))
    } label: {
      LucideIcon.copy.actionIcon(size: 16)
        // Cover text through the trailing edge, leaving the bottom inset free for the horizontal indicator.
        .frame(width: firstLineSide, height: max(16, firstLineSide - 2 * copyBoxInset))
        .background(.regularMaterial)
        .frame(width: touchTargetSide, height: touchTargetSide)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(
      Text(
        verbatim: (copyName ?? label.map(TextMarkdown.withoutMarks)).map {
          l.shared("report.copyNamed", l.isolated($0))
        }
          ?? l.shared("common.copy"))
    )
  }
}

let copyBoxInset: CGFloat = 8

/// Swift treats CRLF as one Character. Keep any preceding blank lines and all other whitespace.
func copyBoxDisplayText(_ text: String) -> String {
  switch text.last {
  case "\r\n", "\n", "\r": String(text.dropLast())
  default: text
  }
}

/// Puts `text` on the clipboard (`PasteClipboard`).
func copyToPasteboard(_ text: String) {
  #if os(iOS)
    PasteClipboard.board.string = text
  #endif
}
