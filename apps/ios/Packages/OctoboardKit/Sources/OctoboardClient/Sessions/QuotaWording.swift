import Foundation
import OctoboardProtocol

/// Which catalog message names a quota window inside a sentence ("session limit", "weekly limit"): a port of the
/// desktop UI's `quotaWindowPhrase`. How the provider calls its windows comes from the daemon's `quota_windows`.
public enum QuotaWording {
  public enum Phrase: Equatable, Sendable {
    /// The catalog key of a phrase that takes no argument.
    case key(String)
    /// A model's own limit (`quota.windowPhrase.weeklyModel`, `monthlyModel`, `sessionModel` or `fiveHourModel`): the
    /// key of the message and the model's name it takes.
    case model(key: String, model: String)
  }

  /// How a model's own window (`weekly_model`, `session_model`, `monthly_model`) is named under the catalog keys that
  /// start with `prefix` (`quota.window` for a label, `quota.windowPhrase` for a phrase): after its model where it names
  /// one (`model` set, the key taking it), else as the plain window (`model` nil), a short one by the provider's own
  /// word for it. Nil for any other kind.
  static func modelOwn(
    _ window: ControlOutput.QuotaWindow, naming: ControlOutput.QuotaWindowNaming?, prefix: String
  ) -> (key: String, model: String?)? {
    let session = naming?.sessionWindow == .session
    let plain: String
    let withModel: String
    switch window.kind {
    case .weeklyModel: (plain, withModel) = ("weekly", "weeklyModel")
    case .monthlyModel: (plain, withModel) = ("monthly", "monthlyModel")
    case .sessionModel:
      (plain, withModel) = (session ? "session" : "fiveHour", session ? "sessionModel" : "fiveHourModel")
    default: return nil
    }
    if let label = window.label, !label.isEmpty { return ("\(prefix).\(withModel)", label) }
    return ("\(prefix).\(plain)", nil)
  }

  public static func phrase(
    _ window: ControlOutput.QuotaWindow, naming: ControlOutput.QuotaWindowNaming?, windows: [ControlOutput.QuotaWindow]
  ) -> Phrase? {
    switch window.kind {
    case .session:
      return .key(naming?.sessionWindow == .session ? "quota.windowPhrase.session" : "quota.windowPhrase.fiveHour")
    case .weekly:
      let allModels = naming?.weeklyAllModels == true && windows.contains { $0.kind == .weeklyModel }
      return .key(allModels ? "quota.windowPhrase.weeklyAll" : "quota.windowPhrase.weekly")
    case .weeklyModel, .sessionModel, .monthlyModel:
      return modelOwn(window, naming: naming, prefix: "quota.windowPhrase").map { named in
        named.model.map { .model(key: named.key, model: $0) } ?? .key(named.key)
      }
    case .creditPeriod:
      if naming?.creditPeriod == .plan { return .key("quota.windowPhrase.plan") }
      switch QuotaRules.creditPeriod(window) {
      case .weekly: return .key("quota.windowPhrase.weekly")
      case .monthly: return .key("quota.windowPhrase.monthly")
      case nil: return .key("quota.windowPhrase.credits")
      }
    default: return nil
    }
  }

  /// The window an `account_quota_exhausted` refusal names, with the windows it is named among: its `window_kind`
  /// (a session, weekly or credit window), `window_minutes` and `model_weekly` params, and the `agent` label, which
  /// names one of `providers`, whose `quota_windows` say how the window is called. Nil when the params do not say it,
  /// and the refusal names the window by its English `window`: a port of the desktop's `refusedQuotaWindow`.
  public static func refusedWindow(
    _ params: [String: String], providers: [ControlOutput.ProviderInfo]
  ) -> RefusedWindow? {
    let kinds: [ControlOutput.QuotaWindowKind] = [.session, .weekly, .creditPeriod]
    guard let kind = kinds.first(where: { $0.rawValue == params["window_kind"] }),
      let provider = providers.first(where: { $0.label == params["agent"] })
    else { return nil }
    let minutes = params["window_minutes"].flatMap(Int.init).flatMap { $0 >= 0 ? $0 : nil }
    let window = ControlOutput.QuotaWindow(
      kind: kind, label: nil, usedPercent: 100, resetsAt: nil, windowMinutes: minutes)
    let modelWeekly = ControlOutput.QuotaWindow(
      kind: .weeklyModel, label: nil, usedPercent: 0, resetsAt: nil, windowMinutes: nil)
    return RefusedWindow(
      window: window, naming: provider.quotaWindows,
      windows: params["model_weekly"] == "true" ? [window, modelWeekly] : [window])
  }

  /// A refused window (`refusedWindow`): the window, how its provider names windows, and the windows it is named among.
  public struct RefusedWindow: Equatable, Sendable {
    public var window: ControlOutput.QuotaWindow
    public var naming: ControlOutput.QuotaWindowNaming
    public var windows: [ControlOutput.QuotaWindow]
  }
}
