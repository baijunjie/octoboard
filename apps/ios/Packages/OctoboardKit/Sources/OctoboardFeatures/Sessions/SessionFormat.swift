import Foundation
import OctoboardClient
import OctoboardProtocol

/// How session records are worded on screen, apart from their own strings.
enum SessionFormat {
  /// The title shown for a session: prefix, current task and default name.
  static func title(_ session: ControlOutput.Session) -> String {
    let parts = session.titleParts
    return parts.count > 1 ? parts.map { "\u{2068}\($0)\u{2069}" }.joined(separator: "｜") : parts.first ?? ""
  }

  /// An absolute date with year, month, day, hour and minute, in the interface's language and the local time zone.
  static func date(_ milliseconds: Int, _ l: Localizer) -> String {
    Date(epochMilliseconds: milliseconds).formatted(
      Date.FormatStyle(date: .abbreviated, time: .shortened).locale(l.locale))
  }

  /// The model and reasoning effort a session runs with, as the daemon's records spell them: the observed ones, else
  /// the ones the session pins; nil while none is known.
  static func modelLine(_ session: ControlOutput.Session) -> String? {
    let model = session.observedModel ?? session.model.value
    let effort = session.observedEffort ?? session.effort.value ?? session.defaultEffort
    let parts = [model, effort].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }
}
