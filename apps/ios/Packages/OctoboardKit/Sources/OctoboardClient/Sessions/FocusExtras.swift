import Foundation
import OctoboardProtocol

/// The palette a console session's colour is chosen from, in the order the Colour submenu lists it ("Choosing the
/// colour" in `docs/product/sidebar-session-rows.md`).
public enum ConsoleSessionPalette {
  public static let colours: [ControlOutput.ConsoleSessionColour] = [
    .red, .orange, .amber, .yellow, .lime, .green, .teal, .cyan, .sky, .blue, .indigo, .violet, .fuchsia, .pink,
    .brown, .gray,
  ]

  /// Whether `session`'s menu offers Colour: a console session's, while it is not archived.
  public static func offersColour(_ session: ControlOutput.Session) -> Bool {
    session.kind == .console && session.status != .archived
  }

  /// Giving `session` `colour`, titled as the desktop window titles a refusal; nil for a colour this build does not
  /// know, which is never acted on.
  public static func set(_ colour: ControlOutput.ConsoleSessionColour, on session: ControlOutput.Session)
    -> SessionRequest?
  {
    if case .unrecognized = colour { return nil }
    return SessionRequest(
      body: .setSessionColour(
        .init(session: session.id, colour: ControlInput.ConsoleSessionColour(rawValue: colour.rawValue))),
      failureTitleKey: "sidebar.session.colourFailedTitle")
  }
}

/// Stepping through the switch strip's chips ("The switch strip" in `docs/product/focus-mode.md`).
public enum SwitchStripCycling {
  public enum Step: Sendable {
    case next
    case previous
  }

  /// The console session `step` from `current` among `ids` (the chips in order), going round from either end; nil while
  /// there is no other chip to move to. A `current` the strip does not hold starts from the first chip going forward
  /// and from the last going back.
  public static func target(from current: String, in ids: [String], step: Step) -> String? {
    guard ids.count > 1 else { return nil }
    guard let at = ids.firstIndex(of: current) else { return step == .next ? ids.first : ids.last }
    let offset = step == .next ? 1 : ids.count - 1
    return ids[(at + offset) % ids.count]
  }
}
