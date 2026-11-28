import SwiftUI

/// The warning above a session's terminal or composer. A summary can be shortened only when Details
/// offers the full message. A composer warning is read together with its sole action.
struct SessionWarning<Details: View>: View {
  let summary: String
  let direction: LayoutDirection
  let details: Details?
  let dismissLabel: String
  let combineForVoiceOver: Bool
  let onDismiss: () -> Void
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let mark = LucideIcon.triangleAlert.view(size: 15)
      .foregroundStyle(SemanticForeground.warningMark.color)
      .accessibilityHidden(true)
    let accessibilitySize = dynamicTypeSize.isAccessibilitySize
    let dismiss = Button(action: onDismiss) {
      CloseIcon()
        // The × has more whitespace inside its frame than the triangle. Keep their visible insets equal
        // and let the trailing part of the hit target use 8 pt of the banner's 10 pt outer margin.
        .padding(.leading, 8)
        .padding(.trailing, 20)
        .frame(
          minWidth: touchTargetSide, minHeight: details == nil ? wrappedDismissHeight : touchTargetSide,
          alignment: .trailing
        )
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(verbatim: dismissLabel))
    .accessibilityHint(Text(verbatim: summary), isEnabled: !combineForVoiceOver)
    .padding(.trailing, -8)
    return Group {
      if let details {
        if accessibilitySize {
          // At the accessibility text sizes the controls would leave the summary no width on a narrow phone: the
          // summary takes a row of its own, over a few lines, with × at its end, and Details has the row under it.
          VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstLineCenter, spacing: 4) {
              mark
              text(lines: 3)
              dismiss
            }
            .padding(.top, 6)
            HStack(spacing: 0) {
              Spacer(minLength: 0)
              details
            }
            .padding(.trailing, 15)
            .padding(.bottom, 6)
          }
        } else {
          HStack(alignment: .firstLineCenter, spacing: 4) {
            mark
            text(lines: 1)
            HStack(spacing: 0) {
              details
              dismiss
            }
          }
        }
      } else {
        // With no Details the summary wraps over as many lines as it takes, the mark and × on its first line. The
        // text and its insets alone set the height, 44 pt at the least: a footnote line with its insets is shorter than
        // the × target, which would otherwise push the first line down and leave more space above it than below the last.
        HStack(alignment: .firstLineCenter, spacing: 4) {
          mark
          text(lines: nil)
            .padding(.vertical, sessionWarningTextInset)
          dismiss
            .padding(.vertical, -sessionWarningTextInset)
        }
        .frame(minHeight: touchTargetSide)
      }
    }
    .padding(.leading, 15)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(SemanticForeground.warningMark.color.opacity(0.45)))
    .padding(.horizontal, 10)
    .accessibilityElement(children: combineForVoiceOver ? .combine : .contain)
  }

  private func text(lines: Int?) -> some View {
    Text(verbatim: summary)
      .font(.footnote)
      .lineLimit(lines)
      .firstLineCenterGuide()
      .truncationMode(.tail)
      .frame(maxWidth: .infinity, alignment: .leading)
      .layoutPriority(1)
      .environment(\.layoutDirection, direction)
  }
}

/// The space above and below a summary shown whole, over more than one line.
let sessionWarningTextInset: CGFloat = 13

/// The height of the × target beside a summary shown whole. Centered on the first line, it reaches past the warning's
/// top, where the composer's scroll view cuts it off: 44 pt are left inside at the smallest text size, and the targets
/// of two warnings 6 pt apart stay clear of each other.
private let wrappedDismissHeight: CGFloat = 48
