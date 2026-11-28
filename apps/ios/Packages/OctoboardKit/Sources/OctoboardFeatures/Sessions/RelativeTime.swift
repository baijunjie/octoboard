import Foundation
import OctoboardClient

/// A short relative time in the interface’s language.
enum RelativeTime {
  static func text(_ milliseconds: Int, now: Date, _ l: Localizer) -> String {
    let date = Date(epochMilliseconds: milliseconds)
    let formatter = RelativeDateTimeFormatter()
    formatter.locale = l.locale
    formatter.unitsStyle = .short
    formatter.dateTimeStyle = .named
    // Under a minute reads as now (the formatter says "in 0 seconds" or "now" by language).
    return formatter.localizedString(for: abs(now.timeIntervalSince(date)) < 60 ? now : date, relativeTo: now)
  }
}
