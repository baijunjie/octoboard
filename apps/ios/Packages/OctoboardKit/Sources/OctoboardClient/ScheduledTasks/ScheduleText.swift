import Foundation
import OctoboardProtocol

/// The kinds of schedule this build words and edits, in the order the form's picker lists them.
public enum ScheduleKind: String, CaseIterable, Sendable {
  case once, hourly, daily, weekdays, weekly, monthly, yearly, manual

  /// The kind of `schedule`, nil for one a newer daemon sends.
  public init?(_ schedule: ControlOutput.Schedule) {
    switch schedule {
    case .once: self = .once
    case .hourly: self = .hourly
    case .daily: self = .daily
    case .weekdays: self = .weekdays
    case .weekly: self = .weekly
    case .monthly: self = .monthly
    case .yearly: self = .yearly
    case .manual: self = .manual
    case .unrecognized: return nil
    }
  }

  /// The kind's name in the picker.
  public var labelKey: String { "scheduledTasks.schedule.\(rawValue)" }
}

/// The time zone the scheduled tasks are shown and entered in: the daemon's (`scheduled_tasks_listed`'s `time_zone`),
/// or the phone's own where the daemon names none or one this phone does not know; `named` writes the zone after an
/// instant, where it differs from the phone's.
public struct TaskZone: Equatable, Sendable {
  public var zone: TimeZone
  public var named: Bool

  public init(daemon identifier: String?, local: TimeZone = .current) {
    if let identifier, let zone = TimeZone(identifier: identifier) {
      self.zone = zone
      named = zone.identifier != local.identifier
    } else {
      zone = local
      named = false
    }
  }
}

/// The words of a schedule, ported from the desktop window's `scheduledTasks/scheduleText.ts`: dates, times, days and
/// durations are formatted for the language shown with Foundation's formatters, as the window does with `Intl`.
public enum ScheduleText {
  /// The days of the week, Monday first, as the daemon names them.
  public static let weekdays: [ControlOutput.Weekday] = [
    .monday, .tuesday, .wednesday, .thursday, .friday, .saturday, .sunday,
  ]

  private static let utc = TimeZone(identifier: "UTC")!

  private static func formatter(_ locale: Locale, _ template: String, zone: TimeZone) -> DateFormatter {
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = zone
    formatter.setLocalizedDateFormatFromTemplate(template)
    return formatter
  }

  /// A time of day as the language writes one ("9:30 AM", "09:30").
  public static func timeOfDay(_ locale: Locale, hour: Int, minute: Int) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = utc
    let date = calendar.date(from: DateComponents(year: 1990, month: 1, day: 1, hour: hour, minute: minute)) ?? Date()
    return formatter(locale, "jmm", zone: utc).string(from: date)
  }

  /// A day of the month as the language writes one ("15", "15日").
  public static func dayOfMonth(_ locale: Locale, _ day: Int) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = utc
    let date = calendar.date(from: DateComponents(year: 1990, month: 1, day: day, hour: 12)) ?? Date()
    return formatter(locale, "d", zone: utc).string(from: date)
  }

  /// The name of `month` (1 to 12) on its own ("March").
  public static func monthName(_ locale: Locale, _ month: Int) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = utc
    let date = calendar.date(from: DateComponents(year: 1990, month: month, day: 1, hour: 12)) ?? Date()
    return formatter(locale, "MMMM", zone: utc).string(from: date)
  }

  /// The most days `month` (1 to 12) has in any year: 29 for February.
  public static func maxDayOfMonth(_ month: Int) -> Int {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = utc
    let first = calendar.date(from: DateComponents(year: 2024, month: month, day: 1)) ?? Date()
    return calendar.range(of: .day, in: .month, for: first)?.count ?? 31
  }

  /// A day of a month as the language writes the date without a year ("March 15", "3月15日"), `long` or short ("Mar
  /// 15"). Formatted in 2024, a leap year, so that 29 February has a name.
  public static func monthDay(_ locale: Locale, month: Int, day: Int, long: Bool) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = utc
    let date = calendar.date(from: DateComponents(year: 2024, month: month, day: day, hour: 12)) ?? Date()
    return formatter(locale, long ? "MMMMd" : "MMMd", zone: utc).string(from: date)
  }

  /// The name of `day`, short ("Mon") or long ("Monday"); nil for a day this build does not know.
  public static func weekdayName(_ locale: Locale, _ day: ControlOutput.Weekday, long: Bool = false) -> String? {
    guard let offset = weekdays.firstIndex(of: day) else { return nil }
    let formatter = DateFormatter()
    formatter.locale = locale
    // The symbols start on Sunday; the daemon's week on Monday.
    let symbols = (long ? formatter.weekdaySymbols : formatter.shortWeekdaySymbols) ?? []
    let index = (offset + 1) % 7
    return index < symbols.count ? symbols[index] : nil
  }

  /// An instant in milliseconds as a date and time in `zone` ("Mon, Nov 24, 2026, 9:30 AM"), with the zone's short
  /// name after it where it is named.
  public static func instant(_ locale: Locale, _ milliseconds: Int, zone: TaskZone) -> String {
    formatter(locale, zone.named ? "EEEMMMdyjmmz" : "EEEMMMdyjmm", zone: zone.zone)
      .string(from: Date(epochMilliseconds: milliseconds))
  }

  /// An instant as a short date and time in `zone`, for a one-off in a narrow row ("Nov 21, 4:07 AM").
  public static func shortInstant(_ locale: Locale, _ milliseconds: Int, zone: TaskZone) -> String {
    formatter(locale, "MMMdjmm", zone: zone.zone).string(from: Date(epochMilliseconds: milliseconds))
  }

  /// The day of the month `milliseconds` falls on in `zone`.
  public static func dayOfMonth(at milliseconds: Int, zone: TimeZone) -> Int {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return calendar.component(.day, from: Date(epochMilliseconds: milliseconds))
  }

  /// The month (1 to 12) `milliseconds` falls in, in `zone`.
  public static func month(at milliseconds: Int, zone: TimeZone) -> Int {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return calendar.component(.month, from: Date(epochMilliseconds: milliseconds))
  }

  /// The known days among `days`, in week order, as a list ("Mon, Wed, and Fri").
  static func daysList(_ locale: Locale, _ days: [ControlOutput.Weekday]) -> String {
    ListWording.joined(weekdays.filter(days.contains).compactMap { weekdayName(locale, $0) }, locale: locale)
  }

  /// `minute` in two digits, in the language's digits.
  static func twoDigits(_ locale: Locale, _ minute: Int) -> String {
    let formatter = NumberFormatter()
    formatter.locale = locale
    formatter.minimumIntegerDigits = 2
    formatter.usesGroupingSeparator = false
    return formatter.string(from: NSNumber(value: minute)) ?? String(format: "%02d", minute)
  }

  /// A schedule in words, for the header and the requests ("Every day at 9:00 AM"); nil for a kind a newer daemon
  /// sends, which the caller leaves out with whatever it would be joined to.
  public static func words(
    _ schedule: ControlOutput.Schedule, locale: Locale, zone: TaskZone, _ words: RequestSentence.Words
  ) -> String? {
    switch schedule {
    case .once(let once):
      return words.shared("scheduledTasks.scheduleWords.once", [instant(locale, once.runAt, zone: zone)])
    case .hourly(let hourly):
      return words.shared("scheduledTasks.scheduleWords.hourly", ["\(hourly.minute)"])
    case .daily(let daily):
      return words.shared("scheduledTasks.scheduleWords.daily", [time(locale, daily.time)])
    case .weekdays(let weekdays):
      return words.shared("scheduledTasks.scheduleWords.weekdays", [time(locale, weekdays.time)])
    case .weekly(let weekly):
      return words.shared(
        "scheduledTasks.scheduleWords.weekly", [daysList(locale, weekly.days), time(locale, weekly.time)])
    case .monthly(let monthly):
      return words.shared(
        "scheduledTasks.scheduleWords.monthly", [dayOfMonth(locale, monthly.day), time(locale, monthly.time)])
    case .yearly(let yearly):
      return words.shared(
        "scheduledTasks.scheduleWords.yearly",
        [monthDay(locale, month: yearly.month, day: yearly.day, long: true), time(locale, yearly.time)])
    case .manual:
      return words.shared("scheduledTasks.scheduleWords.manual", [])
    case .unrecognized:
      return nil
    }
  }

  /// A schedule in a few words for a narrow row ("Daily 8:00 AM", "Hourly :15"); nil for a kind a newer daemon sends.
  public static func short(
    _ schedule: ControlOutput.Schedule, locale: Locale, zone: TaskZone, _ words: RequestSentence.Words
  ) -> String? {
    switch schedule {
    case .once(let once):
      return shortInstant(locale, once.runAt, zone: zone)
    case .hourly(let hourly):
      return hourly.minute == 0
        ? words.shared("scheduledTasks.scheduleShort.hourlyOnTheHour", [])
        : words.shared("scheduledTasks.scheduleShort.hourly", [twoDigits(locale, hourly.minute)])
    case .daily(let daily):
      return words.shared("scheduledTasks.scheduleShort.daily", [time(locale, daily.time)])
    case .weekdays(let weekdays):
      return words.shared("scheduledTasks.scheduleShort.weekdays", [time(locale, weekdays.time)])
    case .weekly(let weekly):
      return words.shared(
        "scheduledTasks.scheduleShort.weekly", [daysList(locale, weekly.days), time(locale, weekly.time)])
    case .monthly(let monthly):
      return words.shared(
        "scheduledTasks.scheduleShort.monthly", [dayOfMonth(locale, monthly.day), time(locale, monthly.time)])
    case .yearly(let yearly):
      return words.shared(
        "scheduledTasks.scheduleShort.yearly",
        [monthDay(locale, month: yearly.month, day: yearly.day, long: false), time(locale, yearly.time)])
    case .manual:
      return words.shared("scheduledTasks.scheduleShort.manual", [])
    case .unrecognized:
      return nil
    }
  }

  private static func time(_ locale: Locale, _ time: ControlOutput.TimeOfDay) -> String {
    timeOfDay(locale, hour: time.hour, minute: time.minute)
  }

  public static let minute = 60_000
  public static let hour = 60 * minute
  public static let day = 24 * hour

  /// How long until `at` as `now` stands, naming at most `units` units, the largest of days, hours and minutes,
  /// rounded down ("in 2 hr 15 min"); under a minute, or past, "in < 1 min".
  public static func countdown(
    to at: Int, now: Int, units: Int = 2, locale: Locale, _ words: RequestSentence.Words
  ) -> String {
    let left = at - now
    guard left >= minute else { return words.shared("scheduledTasks.countdown.soon", []) }
    var parts: [(NSCalendar.Unit, Int)]
    if left >= day {
      parts = [(.day, left / day), (.hour, (left % day) / hour)]
    } else if left >= hour {
      parts = [(.hour, left / hour), (.minute, (left % hour) / minute)]
    } else {
      parts = [(.minute, left / minute)]
    }
    parts = Array(parts.filter { $0.1 > 0 }.prefix(units))
    var components = DateComponents()
    for (unit, count) in parts {
      switch unit {
      case .day: components.day = count
      case .hour: components.hour = count
      default: components.minute = count
      }
    }
    let formatter = DateComponentsFormatter()
    var calendar = Calendar(identifier: .gregorian)
    calendar.locale = locale
    formatter.calendar = calendar
    formatter.unitsStyle = .short
    formatter.allowedUnits = parts.reduce([]) { $0.union($1.0) }
    formatter.maximumUnitCount = units
    let duration = formatter.string(from: components) ?? ""
    return words.shared("scheduledTasks.countdown.in", [duration])
  }
}
