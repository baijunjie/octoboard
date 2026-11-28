import Foundation
import OctoboardProtocol

/// How the settings a client holds travel in a configuration document ("The settings a client holds" in
/// `docs/product/settings-in-a-configuration.md`): the daemon builds none of them, stores none and passes them through
/// an import's reply, so a client adds its own to the `settings` of a document it saves, for the sections chosen, and
/// applies the sorting the daemon echoes after import. Appearance is kept on this device.
public enum ClientSettingsDocument {
  /// The values a document carries that this app can stand behind; each is nil where the document carries none, or one
  /// this app does not know, which leaves the app's own as it is.
  public struct Values: Equatable, Sendable {
    public var sessions: SessionOrder.Sessions?
    public var activeProjects: SessionOrder.ActiveProjects?
    public var inactiveProjects: SessionOrder.InactiveProjects?

    public init() {}

    /// Whether the document carries a part of the sorting.
    public var hasSorting: Bool { sessions != nil || activeProjects != nil || inactiveProjects != nil }
  }

  public static func fields(_ settings: ClientSettings, sections: [ControlInput.SettingsSection]) -> [String: JSONValue]
  {
    var fields: [String: JSONValue] = [:]
    if sections.contains(.general) {
      fields["session_order"] = .object([
        "sessions": .string(settings.sessionOrder.sessions.rawValue),
        "active_projects": .string(settings.sessionOrder.activeProjects.rawValue),
        "inactive_projects": .string(settings.sessionOrder.inactiveProjects.rawValue),
      ])
    }
    return fields
  }

  /// The values `settings` (a document's, as read from a file) carries that this app can stand behind.
  public static func values(in settings: JSONValue?) -> Values {
    guard case .object(let fields)? = settings else { return Values() }
    func text(_ key: String, in object: [String: JSONValue]) -> String? {
      if case .string(let value)? = object[key] { return value }
      return nil
    }
    var values = Values()
    if case .object(let order)? = fields["session_order"] {
      values.sessions = text("sessions", in: order).flatMap(SessionOrder.Sessions.init)
      values.activeProjects = text("active_projects", in: order).flatMap(SessionOrder.ActiveProjects.init)
      values.inactiveProjects = text("inactive_projects", in: order).flatMap(SessionOrder.InactiveProjects.init)
    }
    return values
  }

  /// The values the daemon says it applied (`configuration_imported.settings_applied`), which are the ones to apply
  /// here.
  public static func values(applied settings: ControlOutput.DocumentSettings?) -> Values {
    guard let settings else { return Values() }
    var values = Values()
    values.sessions = settings.sessionOrder?.sessions.flatMap(SessionOrder.Sessions.init)
    values.activeProjects = settings.sessionOrder?.activeProjects.flatMap(SessionOrder.ActiveProjects.init)
    values.inactiveProjects = settings.sessionOrder?.inactiveProjects.flatMap(SessionOrder.InactiveProjects.init)
    return values
  }

  /// Applies `values` to `settings`; a value the document did not carry is left as it is, and so is a part of the
  /// sorting it did not carry.
  public static func apply(_ values: Values, to settings: inout ClientSettings) {
    if let sessions = values.sessions { settings.sessionOrder.sessions = sessions }
    if let active = values.activeProjects { settings.sessionOrder.activeProjects = active }
    if let inactive = values.inactiveProjects { settings.sessionOrder.inactiveProjects = inactive }
  }
}
