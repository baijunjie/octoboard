import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// How session records are worded on screen, apart from their own strings.
enum SessionFormat {
  /// The title shown for a session: its own, else the terminal's.
  static func title(_ session: ControlOutput.Session) -> String {
    session.title.isEmpty ? (session.terminalTitle ?? "") : session.title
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

  /// A console session's colour.
  static func colour(_ colour: ControlOutput.ConsoleSessionColour?) -> Color {
    switch colour {
    case .red: .red
    case .orange: .orange
    case .amber, .yellow: .yellow
    case .lime, .green: .green
    case .teal: .teal
    case .cyan: .cyan
    case .sky: .mint
    case .blue: .blue
    case .indigo: .indigo
    case .violet, .fuchsia: .purple
    case .pink: .pink
    case .brown: .brown
    case .gray, .unrecognized, nil: .gray
    }
  }
}
