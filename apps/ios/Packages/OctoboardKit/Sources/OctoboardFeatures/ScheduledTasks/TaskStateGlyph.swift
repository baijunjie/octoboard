import SwiftUI

/// The leading icon of a task's row, which shows the task's state. Every state takes the same box, so the title beside
/// it never moves when the state changes. The row names the state for VoiceOver; the icon itself is hidden.
struct TaskStateGlyph: View {
  enum Kind {
    case enabled
    /// The same clock crossed out, in the secondary color.
    case off
    /// Shown for a task at work whether or not it is enabled.
    case running

    var labelKey: String {
      switch self {
      case .enabled: "scheduledTasks.form.enabled"
      case .off: "scheduledTasks.row.off"
      case .running: "scheduledTasks.running"
      }
    }
  }

  let kind: Kind
  @ScaledMetric private var size: CGFloat = 20

  var body: some View {
    Group {
      switch kind {
      case .enabled: LucideIcon.alarmClock.view(size: 20).foregroundStyle(Color.primary)
      case .off: LucideIcon.alarmClockOff.view(size: 20).foregroundStyle(Color.secondary)
      case .running: LoadingIndicator.inline()
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}
