import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// A button that puts `text` on the pasteboard, its icon turning to a check mark for a moment and VoiceOver told it was
/// copied. `accessibilityName` names it where several such buttons on a screen share `label` (Copy Standard output).
struct CopyButton: View {
  var text: String
  var label: String
  var accessibilityName: String?
  @State private var copied = false
  @Environment(\.localizer) private var l

  var body: some View {
    Button {
      copyToPasteboard(text)
      copied = true
      // The check mark alone would tell only those who see it.
      AccessibilityNotification.Announcement(l.shared("common.copied")).post()
      Task {
        try? await Task.sleep(for: .seconds(1.5))
        copied = false
      }
    } label: {
      Label(label, systemImage: copied ? "checkmark" : "doc.on.doc").touchTarget()
    }
    .accessibilityLabel(Text(verbatim: accessibilityName ?? label))
  }
}

/// Puts `text` on the device's pasteboard.
func copyToPasteboard(_ text: String) {
  #if canImport(UIKit)
    UIPasteboard.general.string = text
  #endif
}
