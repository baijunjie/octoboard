import Foundation
import OctoboardProtocol

/// The palette a hub session's colour is chosen from, in the order the Colour submenu lists it ("Choosing the
/// colour" in `docs/product/sidebar-session-rows.md`).
public enum HubSessionPalette {
  public static let colours: [ControlOutput.HubSessionColour] = [
    .red, .orange, .amber, .yellow, .lime, .green, .teal, .cyan, .sky, .blue, .indigo, .violet, .fuchsia, .pink,
    .brown, .gray,
  ]

  /// The colour shown on the session's sidebar row. A project session takes it only from its immediate hub session owner.
  public static func rowColour(_ session: ControlOutput.Session, owner: ControlOutput.Session?)
    -> ControlOutput.HubSessionColour?
  {
    if session.kind == .hub { return session.colour }
    guard session.kind == .project, owner?.kind == .hub else { return nil }
    return owner?.colour
  }

  /// Whether `session`'s menu offers Colour: a hub session's, while it is not archived.
  public static func offersColour(_ session: ControlOutput.Session) -> Bool {
    session.kind == .hub && session.status != .archived
  }

  /// Giving `session` `colour`, titled as the desktop window titles a refusal; nil for a colour this build does not
  /// know, which is never acted on.
  public static func set(_ colour: ControlOutput.HubSessionColour, on session: ControlOutput.Session)
    -> SessionRequest?
  {
    if case .unrecognized = colour { return nil }
    return SessionRequest(
      body: .setSessionColour(
        .init(session: session.id, colour: ControlInput.HubSessionColour(rawValue: colour.rawValue))),
      failureTitleKey: "sidebar.session.colourFailedTitle")
  }
}
