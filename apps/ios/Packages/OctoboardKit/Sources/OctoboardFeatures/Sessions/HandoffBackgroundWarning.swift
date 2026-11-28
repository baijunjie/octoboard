import SwiftUI

/// The warning of a handoff for the work the original left running in the background (`Session.background_tasks`):
/// archiving the original ends its process, and what the agent runs in the background may end with it, while the new
/// session is told of the tasks. `count` is how many there are; nothing is shown for none. The tasks themselves are for
/// the new session, in the handoff package, and are not listed. The desktop window's `HandoffBackgroundWarning`: in the
/// Hand off dialog under the subject sentence, in a handoff request's form under what holds it. It is announced with
/// `announcingHandoffBackground`, hung on the `Form` that holds it (the Hand off dialog's, and the request sheet's in
/// `SessionRequestView`), which is there whether or not the warning is; never on a `Group`, which would repeat it for
/// each of its children.
struct HandoffBackgroundWarning: View {
  var count: Int
  @Environment(\.localizer) private var l

  var body: some View {
    if count > 0 {
      Section {
        Label {
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: l.shared("dialog.handoff.backgroundTitle")).fontWeight(.semibold)
            Text(verbatim: l.shared("dialog.handoff.background", count)).font(.footnote)
          }
        } icon: {
          Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
      }
    }
  }
}

extension View {
  /// Announces the handoff's background-tasks warning once it appears after the form is shown, `count` being what
  /// `HandoffBackgroundWarning` is given.
  func announcingHandoffBackground(_ count: Int, _ l: Localizer) -> some View {
    onChange(of: count > 0) { _, shown in
      if shown {
        AccessibilityNotification.Announcement(
          l.shared("dialog.handoff.backgroundTitle") + "\n" + l.shared("dialog.handoff.background", count)
        ).post()
      }
    }
  }
}
