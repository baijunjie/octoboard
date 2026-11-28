import Foundation
import OctoboardProtocol

/// How the settings a client holds travel in a configuration document ("The settings a client holds" in
/// `docs/product/settings-in-a-configuration.md`): the daemon builds none of them, stores none and passes them through
/// an import's reply, so a client adds its own to the `settings` of a document it saves, for the sections chosen, and
/// applies them from what the daemon says it applied. The field names are the desktop window's
/// (`configuration/clientSettings.ts`). The phone writes the sorting under General and the theme, the Markdown style
/// and the terminal font size under Appearance; the app lock is not among them. The desktop's terminal scroll speed
/// (`terminal_scroll_speed`) has no counterpart here, since touch scrolling follows the finger: the app neither writes
/// nor reads it, and an import applies none.
public enum ClientSettingsDocument {
  /// The values a document carries that this app can stand behind; each is nil where the document carries none, or one
  /// this app does not know, which leaves the app's own as it is.
  public struct Values: Equatable, Sendable {
    public var theme: ClientSettings.Theme?
    public var markdownStyle: ClientSettings.MarkdownStyle?
    public var terminalFontSize: Int?
    public var sessions: SessionOrder.Sessions?
    public var activeProjects: SessionOrder.ActiveProjects?
    public var inactiveProjects: SessionOrder.InactiveProjects?

    public init() {}

    /// Whether the document carries a part of the sorting.
    public var hasSorting: Bool { sessions != nil || activeProjects != nil || inactiveProjects != nil }
  }

  /// The largest pixel size the daemon keeps, a `u32`.
  private static let maxPixelSize = 4_294_967_295.0

  /// The fields a document saved here gets for `sections`: for General the sorting (all three parts), for Appearance
  /// the theme, the Markdown style and the terminal font size.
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
    if sections.contains(.appearance) {
      fields["appearance"] = .string(settings.theme.rawValue)
      fields["markdown_style"] = .string(settings.markdownStyle.rawValue)
      fields["terminal_font_size"] = .number(Double(settings.terminalFontSize))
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
    values.theme = text("appearance", in: fields).flatMap(ClientSettings.Theme.init)
    values.markdownStyle = text("markdown_style", in: fields).flatMap(ClientSettings.MarkdownStyle.init)
    if case .number(let size)? = fields["terminal_font_size"] { values.terminalFontSize = pixelSize(size) }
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
    values.theme = settings.appearance.flatMap(ClientSettings.Theme.init)
    values.markdownStyle = settings.markdownStyle.flatMap(ClientSettings.MarkdownStyle.init)
    values.terminalFontSize = settings.terminalFontSize.flatMap { pixelSize(Double($0)) }
    values.sessions = settings.sessionOrder?.sessions.flatMap(SessionOrder.Sessions.init)
    values.activeProjects = settings.sessionOrder?.activeProjects.flatMap(SessionOrder.ActiveProjects.init)
    values.inactiveProjects = settings.sessionOrder?.inactiveProjects.flatMap(SessionOrder.InactiveProjects.init)
    return values
  }

  /// The whole pixel size a document's value stands for, read as the daemon reads one: a number that is not negative
  /// rounds to the nearest pixel and is held to the range this app offers; anything else (a negative or non-finite
  /// number, one the daemon cannot hold) is no size, so a review never promises a change the daemon drops.
  static func pixelSize(_ value: Double) -> Int? {
    guard value.isFinite, value >= 0, value <= maxPixelSize else { return nil }
    return ClientSettings.clampedFontSize(Int(value.rounded()))
  }

  /// Applies `values` to `settings`; a value the document did not carry is left as it is, and so is a part of the
  /// sorting it did not carry.
  public static func apply(_ values: Values, to settings: inout ClientSettings) {
    if let theme = values.theme { settings.theme = theme }
    if let style = values.markdownStyle { settings.markdownStyle = style }
    if let size = values.terminalFontSize { settings.terminalFontSize = size }
    if let sessions = values.sessions { settings.sessionOrder.sessions = sessions }
    if let active = values.activeProjects { settings.sessionOrder.activeProjects = active }
    if let inactive = values.inactiveProjects { settings.sessionOrder.inactiveProjects = inactive }
  }
}
