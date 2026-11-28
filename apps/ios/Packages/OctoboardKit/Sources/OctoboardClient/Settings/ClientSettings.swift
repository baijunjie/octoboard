import Foundation
import Observation

/// The settings a client holds itself rather than the daemon ("The settings a client holds" in
/// `docs/product/settings-in-a-configuration.md`), kept on the phone for the whole app, not per device: every device's
/// Settings shows and changes the same values. Besides the desktop window's own (the theme, the Markdown style, the
/// terminal font size and the sorting) the app holds whether it is locked behind the device owner's authentication and
/// which view a session opens in.
public struct ClientSettings: Equatable, Sendable {
  public enum Theme: String, CaseIterable, Sendable { case light, dark, system }

  /// The styles of a rendered Markdown document, named for what they imitate (proper names, the same in every
  /// language), as the desktop window's `MARKDOWN_STYLES`.
  public enum MarkdownStyle: String, CaseIterable, Sendable {
    case tailwind, github, newsprint, latex

    public var name: String {
      switch self {
      case .tailwind: "Tailwind"
      case .github: "GitHub"
      case .newsprint: "Newsprint"
      case .latex: "LaTeX"
      }
    }
  }

  public enum Accent: String, CaseIterable, Sendable { case red, orange, green, blue, purple, black }

  /// The interface languages, each named in itself: a copy of the desktop window's `LANGUAGES` and `LANGUAGE_NAMES`,
  /// held to them by `apps/ios/scripts/language-names.test.mjs`.
  public static let languages: [(tag: String, name: String)] = [
    ("ar", "العربية"), ("de", "Deutsch"), ("en", "English"), ("es", "Español"), ("fr", "Français"),
    ("hi", "हिन्दी"), ("id", "Bahasa Indonesia"), ("it", "Italiano"),
    ("ja", "日本語"), ("ko", "한국어"),
    ("pt", "Português"), ("ru", "Русский"), ("th", "ไทย"), ("tr", "Türkçe"), ("vi", "Tiếng Việt"),
    ("zh-CN", "简体中文"), ("zh-TW", "繁體中文"),
  ]

  public static let terminalFontSizes = 10...24
  public static let defaultTerminalFontSize = 15

  /// The interface language tag, or nil to follow the system.
  public var language: String?
  public var theme: Theme = .system
  public var accent: Accent = .blue
  public var conversationFontSize = ClientSettings.defaultTerminalFontSize {
    didSet { conversationFontSize = Self.clampedFontSize(conversationFontSize) }
  }
  public var markdownStyle: MarkdownStyle = .tailwind
  /// In whole points, always within `terminalFontSizes`.
  public var terminalFontSize: Int = ClientSettings.defaultTerminalFontSize {
    didSet { terminalFontSize = Self.clampedFontSize(terminalFontSize) }
  }
  public var sessionOrder: SessionOrder = .standard
  /// Whether opening the app or bringing it back asks for Face ID, Touch ID or the device passcode. Off by default.
  public var appLock = false

  public init() {}

  public static func clampedFontSize(_ size: Int) -> Int {
    min(max(size, terminalFontSizes.lowerBound), terminalFontSizes.upperBound)
  }
}

/// Where the client-held settings are kept: `UserDefaults` in the app, a dictionary in tests.
public protocol ClientSettingsStorage: AnyObject, Sendable {
  func data(forKey key: String) -> Data?
  func set(_ data: Data?, forKey key: String)
}

/// `UserDefaults` as the storage, the app's standard defaults unless another suite is named.
public final class UserDefaultsStorage: ClientSettingsStorage, @unchecked Sendable {
  private let defaults: UserDefaults

  public init(_ defaults: UserDefaults = .standard) {
    self.defaults = defaults
  }

  public func data(forKey key: String) -> Data? { defaults.data(forKey: key) }
  public func set(_ data: Data?, forKey key: String) { defaults.set(data, forKey: key) }
}

/// A storage in memory, for tests and previews.
public final class MemoryStorage: ClientSettingsStorage, @unchecked Sendable {
  private var values: [String: Data] = [:]
  private let lock = NSLock()

  public init() {}

  public func data(forKey key: String) -> Data? { lock.withLock { values[key] } }
  public func set(_ data: Data?, forKey key: String) { lock.withLock { values[key] = data } }
}

/// The client-held settings, read once from `storage` and written back on every change. The stored form is one JSON
/// object whose fields are read one by one: a field missing, or holding a value this build does not know (a newer
/// build's), takes its default and leaves the others as stored.
@MainActor
@Observable
public final class ClientSettingsStore {
  public static let storageKey = "clientSettings"

  public var settings: ClientSettings {
    didSet { if settings != oldValue { save() } }
  }

  @ObservationIgnored private let storage: any ClientSettingsStorage

  public init(storage: any ClientSettingsStorage = UserDefaultsStorage()) {
    self.storage = storage
    settings = Self.decode(storage.data(forKey: Self.storageKey))
  }

  /// Puts the terminal font size back to its default.
  public func resetTerminalFontSize() {
    settings.terminalFontSize = ClientSettings.defaultTerminalFontSize
  }

  private func save() {
    storage.set(Self.encode(settings), forKey: Self.storageKey)
  }

  static func encode(_ settings: ClientSettings) -> Data? {
    var object: [String: Any] = [
      "theme": settings.theme.rawValue,
      "accent": settings.accent.rawValue,
      "conversationFontSize": settings.conversationFontSize,
      "markdownStyle": settings.markdownStyle.rawValue,
      "terminalFontSize": settings.terminalFontSize,
      "sessionOrder": [
        "sessions": settings.sessionOrder.sessions.rawValue,
        "activeProjects": settings.sessionOrder.activeProjects.rawValue,
        "inactiveProjects": settings.sessionOrder.inactiveProjects.rawValue,
      ],
      "appLock": settings.appLock,
    ]
    object["language"] = settings.language
    return try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
  }

  static func decode(_ data: Data?) -> ClientSettings {
    var settings = ClientSettings()
    guard let data, let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
      return settings
    }
    if let theme = (object["theme"] as? String).flatMap(ClientSettings.Theme.init) { settings.theme = theme }
    if let style = (object["markdownStyle"] as? String).flatMap(ClientSettings.MarkdownStyle.init) {
      settings.markdownStyle = style
    }
    if let size = object["terminalFontSize"] as? Int { settings.terminalFontSize = size }
    settings.conversationFontSize = object["conversationFontSize"] as? Int ?? settings.terminalFontSize
    if let accent = (object["accent"] as? String).flatMap(ClientSettings.Accent.init) { settings.accent = accent }
    if let order = object["sessionOrder"] as? [String: Any] {
      if let value = (order["sessions"] as? String).flatMap(SessionOrder.Sessions.init) {
        settings.sessionOrder.sessions = value
      }
      if let value = (order["activeProjects"] as? String).flatMap(SessionOrder.ActiveProjects.init) {
        settings.sessionOrder.activeProjects = value
      }
      if let value = (order["inactiveProjects"] as? String).flatMap(SessionOrder.InactiveProjects.init) {
        settings.sessionOrder.inactiveProjects = value
      }
    }
    if let language = object["language"] as? String, ClientSettings.languages.contains(where: { $0.tag == language }) {
      settings.language = language
    }
    if let lock = object["appLock"] as? Bool { settings.appLock = lock }
    return settings
  }
}
