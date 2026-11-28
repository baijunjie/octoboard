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
}
