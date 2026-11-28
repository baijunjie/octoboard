import Foundation
import OctoboardProtocol

// How an account's quota reading is drawn: a port of the desktop UI's `accounts/quotaFormat.ts` and the state rules of
// `quota/AccountQuotaSummary.tsx` that do not depend on wording.

/// The catalog message that names a quota window as a label ("Session", "5h", "Weekly").
public enum QuotaWindowLabel: Equatable, Sendable {
  /// The catalog key of a label that takes no argument.
  case key(String)
  /// A model's own window (`quota.window.weeklyModel`, `monthlyModel`, `sessionModel` or `fiveHourModel`): the key of
  /// the message and the model's name it takes.
  case model(key: String, model: String)
}

/// Why a reading that has no current windows is not simply good.
public enum QuotaFailure: Equatable, Sendable {
  /// The read failed and there is nothing earlier to show.
  case failed
  /// The read failed and the last good windows are still held.
  case stale
}

/// An account's login state as its reading says.
public enum QuotaLoginState: Equatable, Sendable {
  case loggedIn
  case notLoggedIn
}

/// The two layers of a combined meter: the short window and the account-wide weekly one beneath it.
public struct QuotaLayers: Equatable, Sendable {
  public var session: ControlOutput.QuotaWindow
  public var weekly: ControlOutput.QuotaWindow?
}

/// What the meter list of an account draws: a window alone, or the two-layer pair.
public enum QuotaMeterItem: Equatable, Sendable {
  case single(ControlOutput.QuotaWindow)
  case pair(session: ControlOutput.QuotaWindow, weekly: ControlOutput.QuotaWindow)

  public var id: String {
    switch self {
    case .single(let window): "\(window.kind.rawValue):\(window.label ?? "")"
    case .pair(let session, _): "\(session.kind.rawValue):\(session.label ?? "")"
    }
  }
}

public enum QuotaPresentation {
  private static func order(_ kind: ControlOutput.QuotaWindowKind) -> Int? {
    switch kind {
    case .session: 0
    case .weekly: 1
    case .creditPeriod: 2
    // A model's own windows share one rank, so they keep the daemon's order: each model's 5-hour window, then its
    // weekly one.
    case .weeklyModel, .sessionModel, .monthlyModel: 3
    default: nil
    }
  }

  /// The windows of a kind this build knows: a newer daemon's kind is not shown.
  public static func known(_ windows: [ControlOutput.QuotaWindow]) -> [ControlOutput.QuotaWindow] {
    windows.filter { order($0.kind) != nil }
  }

  /// The known windows with the account-wide ones before a model's own, whatever order the agent answered in.
  public static func ordered(_ windows: [ControlOutput.QuotaWindow]) -> [ControlOutput.QuotaWindow] {
    known(windows).enumerated().sorted { (order($0.element.kind)!, $0.offset) < (order($1.element.kind)!, $1.offset) }
      .map(\.element)
  }

  /// The 5-hour window with the account-wide weekly one beneath it; nil for an account with no short window, which
  /// keeps one bar per window.
  public static func layers(_ windows: [ControlOutput.QuotaWindow]) -> QuotaLayers? {
    guard let session = windows.first(where: { $0.kind == .session }) else { return nil }
    return QuotaLayers(session: session, weekly: windows.first { $0.kind == .weekly })
  }

  /// The compact session indicator excludes model limits and credit pools of unknown or monthly duration.
  public static func usageWindow(_ quota: ControlOutput.AccountQuota?) -> ControlOutput.QuotaWindow? {
    guard let quota, quota.unavailable == nil else { return nil }
    return ordered(quota.windows).first {
      $0.kind == .session || $0.kind == .weekly || ($0.kind == .creditPeriod && QuotaRules.creditPeriod($0) == .weekly)
    }
  }

  /// The meters of an account in drawing order: the session and weekly windows as one pair when both exist.
  public static func meters(_ windows: [ControlOutput.QuotaWindow]) -> [QuotaMeterItem] {
    let ordered = ordered(windows)
    let layers = layers(ordered)
    return ordered.compactMap { window in
      guard let layers, let weekly = layers.weekly else { return .single(window) }
      if window == weekly { return nil }
      return window == layers.session ? .pair(session: window, weekly: weekly) : .single(window)
    }
  }

  /// How much of `window` is left, a whole percent from 0 to 100, as of `now`: a window whose reset has passed is drawn
  /// full until the next reading lands. A used percentage beyond either end is clamped.
  public static func remainingPercent(_ window: ControlOutput.QuotaWindow, now: Int) -> Int {
    if let resets = window.resetsAt, resets <= now { return 100 }
    return Int(min(100, max(0, (100 - window.usedPercent).rounded())))
  }

  /// The fraction of the window's duration left until reset. Unknown and expired windows have no time mark.
  public static func remainingTimeFraction(_ window: ControlOutput.QuotaWindow, now: Int) -> Double? {
    guard let reset = window.resetsAt, reset > now, let minutes = window.windowMinutes, minutes > 0 else {
      return nil
    }
    return min(1, (Double(reset) - Double(now)) / (Double(minutes) * 60_000))
  }

  /// The window's name as a label, named by the provider's own words for its windows (`naming`).
  public static func label(
    _ window: ControlOutput.QuotaWindow, naming: ControlOutput.QuotaWindowNaming?,
    windows: [ControlOutput.QuotaWindow]
  ) -> QuotaWindowLabel? {
    switch window.kind {
    case .session:
      return .key(naming?.sessionWindow == .session ? "quota.window.session" : "quota.window.fiveHour")
    case .weekly:
      let allModels = naming?.weeklyAllModels == true && windows.contains { $0.kind == .weeklyModel }
      return .key(allModels ? "quota.window.weeklyAll" : "quota.window.weekly")
    case .weeklyModel, .sessionModel, .monthlyModel:
      return QuotaWording.modelOwn(window, naming: naming, prefix: "quota.window").map { named in
        named.model.map { .model(key: named.key, model: $0) } ?? .key(named.key)
      }
    case .creditPeriod:
      // The provider's native name for its credit pool comes first, then the length of the current period.
      if naming?.creditPeriod == .plan { return .key("quota.window.plan") }
      switch QuotaRules.creditPeriod(window) {
      case .weekly: return .key("quota.window.weekly")
      case .monthly: return .key("quota.window.monthly")
      case nil: return .key("quota.window.credits")
      }
    default: return nil
    }
  }

  /// Whether the reading is unavailable because the account is not logged in yet: a state, not a failure.
  public static func isNotLoggedIn(_ quota: ControlOutput.AccountQuota) -> Bool {
    QuotaRules.isSignedOut(quota)
  }

  /// How a reading failed, when it did: `failed` with no windows to show, `stale` with the last good windows held.
  /// Neither for a good reading or an account that is simply not logged in.
  public static func failure(_ quota: ControlOutput.AccountQuota) -> QuotaFailure? {
    guard quota.unavailable != nil, !isNotLoggedIn(quota) else { return nil }
    return known(quota.windows).isEmpty ? .failed : .stale
  }

  /// Whether the account is logged in as far as its reading says: logged in when it holds a window of a known kind (the
  /// last good windows of a failed one count) or carries an email with no failure, nil otherwise, which is how the
  /// daemon serves a reading that cannot tell whether the account is signed in.
  public static func loginState(_ reading: QuotaReading) -> QuotaLoginState? {
    guard let quota = reading.quota else { return nil }
    switch AccountRecords.loginState(quota) {
    case .loggedIn?: return .loggedIn
    case .notLoggedIn?: return .notLoggedIn
    case nil: return nil
    }
  }

  /// The plan in display case ("Max", "Plus", "SuperGrok"): a name with a capital after its first letter keeps its own
  /// casing, any other has each word capitalised.
  public static func planLabel(_ plan: String) -> String {
    if plan.dropFirst().contains(where: \.isUppercase) { return plan }
    return plan.split(whereSeparator: { $0 == " " || $0 == "_" || $0 == "-" })
      .map { $0.prefix(1).uppercased() + $0.dropFirst() }
      .joined(separator: " ")
  }

}
