import Foundation
import OctoboardClient
import SwiftUI

/// The system alert cannot position or copy its message. Only output that opens at the end needs this sheet.
struct CommandFailure: Identifiable {
  let failure: PresentedError
  let output: String
  var id: UUID { failure.id }

  init?(_ failure: PresentedError) {
    let error = failure.error
    guard let record = Localizer.daemonCodes[error.code], record.detailBlock, record.detailFromEnd,
      let output = error.params["detail"], !output.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return nil }
    self.failure = failure
    self.output = output
  }

  /// The push title already names the failure. Its plain message would repeat the entire output.
  func message(using l: Localizer, issueURL: String) -> String {
    let guidance = l.guidance(failure.error, issueURL: issueURL, recovery: failure.recovery)
    return (guidance + [failure.device]).joined(separator: "\n\n")
  }
}

/// The same output can recur on a later attempt, which must open at the end again.
struct CommandLogPosition {
  let failureID: UUID
  let anchor: UnitPoint

  func initialAnchor(for id: UUID) -> UnitPoint {
    failureID == id ? anchor : .bottomLeading
  }

  static func fraction(_ offset: CGFloat, travel: CGFloat) -> CGFloat {
    travel > 0 ? min(1, max(0, offset / travel)) : 0
  }
}

struct CommandFailureSheet: View {
  let item: CommandFailure
  @Binding var position: CommandLogPosition?

  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @Environment(\.toasts) private var toasts

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        Divider()
        ScrollView([.horizontal, .vertical]) {
          Text(verbatim: copyBoxDisplayText(item.output))
            .font(.footnote.monospaced())
            .textSelection(.enabled)
            .fixedSize()
            .padding()
        }
        .scrollEdgeFade([.horizontal, .vertical])
        .defaultScrollAnchor(position?.initialAnchor(for: item.id) ?? .bottomLeading)
        .defaultScrollAnchor(.topLeading, for: .alignment)
        .scrollBounceBehavior(.basedOnSize, axes: [.horizontal, .vertical])
        .onScrollPhaseChange { _, phase, context in
          // The sheet changes size as it appears. Only save where a reader stopped scrolling.
          guard phase == .idle else { return }
          let geometry = context.geometry
          let anchor = UnitPoint(
            x: CommandLogPosition.fraction(
              geometry.contentOffset.x, travel: geometry.contentSize.width - geometry.containerSize.width),
            y: CommandLogPosition.fraction(
              geometry.contentOffset.y, travel: geometry.contentSize.height - geometry.containerSize.height))
          position = CommandLogPosition(failureID: item.id, anchor: anchor)
        }
      }
      .environment(\.layoutDirection, .leftToRight)
      .navigationTitle(Text(verbatim: l.shared("error.diagnostics")))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .principal) {
          VStack(spacing: 1) {
            Text(verbatim: l.shared("error.diagnostics")).font(.headline)
            Text(verbatim: item.failure.device).font(.caption).foregroundStyle(.secondary).lineLimit(1)
          }
        }
        ToolbarItem(placement: .topBarLeadingCompat) {
          Button(l.shared("common.copy"), lucide: .copy) {
            copyToPasteboard(item.output)
            toasts?.success(kind: "copied", l.shared("common.copied"))
          }
        }
        ToolbarItem(placement: .topBarTrailingCompat) {
          CloseButton { dismiss() }
        }
      }
    }
  }
}
