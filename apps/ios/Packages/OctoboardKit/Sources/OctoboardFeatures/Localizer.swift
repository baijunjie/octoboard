import Foundation
import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The strings of the language the interface shows. The daemon holds the language (`Settings.interface_language`), as
/// it does for every window; with none set the app follows the system. Strings are looked up in the app bundle's
/// localization of that language, falling back to English for a string a language lacks: `shared` in the table
/// generated from the desktop window's catalogs, `app` in the app's own.
public struct Localizer: Sendable {
  /// Apple's identifier of the language shown (`zh-Hans`, not the UI's `zh-CN`).
  public let language: String
  /// The daemon's host, whose words (its operating system's name, its Trash, its settings app) a message about what
  /// happens there names; nil while the daemon has announced none, when macOS's are used, as on the desktop.
  public let host: ControlOutput.HostInfo?
  /// The daemon's providers, by which a failure names an agent and its quota windows; empty with no device.
  public let providers: [ControlOutput.ProviderInfo]
  /// The device whose screens this localizer words, for what an Issue report says of it (its records' names, its home
  /// directory, its daemon's release); none with no device.
  let reportSource: ReportSource
  private let bundlePath: String?
  private let englishPath: String?

  public init(
    daemonLanguage: String?, host: ControlOutput.HostInfo? = nil, providers: [ControlOutput.ProviderInfo] = [],
    device: DeviceClient? = nil
  ) {
    let preferred = Bundle.main.preferredLocalizations.first ?? "en"
    let language = daemonLanguage.map(Self.appleLocalization) ?? preferred
    self.language = language
    self.host = host
    self.providers = providers
    reportSource = ReportSource(client: device)
    bundlePath = Bundle.main.path(forResource: language, ofType: "lproj")
    englishPath = Bundle.main.path(forResource: "en", ofType: "lproj")
  }

  /// The system's language.
  public static let system = Localizer(daemonLanguage: nil)

  /// The localizer of what `client`'s screens show: its daemon's interface language, host and providers; the system's
  /// with no device.
  @MainActor public static func of(_ client: DeviceClient?) -> Localizer {
    guard let client else { return .system }
    return Localizer(
      daemonLanguage: client.store.settings?.interfaceLanguage ?? nil, host: client.store.host,
      providers: client.store.providers, device: client)
  }

  /// A device held for an Issue report, not kept alive by it.
  struct ReportSource: Sendable {
    weak var client: DeviceClient?
  }

  /// The UI's language tag as Apple names the localization: a copy of the desktop scripts' `appleLocalization`, held to
  /// it by `apps/ios/scripts/apple-localization.test.mjs`.
  static func appleLocalization(_ tag: String) -> String {
    switch tag {
    case "zh-CN": "zh-Hans"
    case "zh-TW": "zh-Hant"
    default: tag
    }
  }

  public var locale: Locale { Locale(identifier: language) }

  public var layoutDirection: LayoutDirection {
    Locale.Language(identifier: language).characterDirection == .rightToLeft ? .rightToLeft : .leftToRight
  }

  /// A string the app shares with the desktop window, its arguments filled with `arguments`: a `String` for each
  /// `%N$@`, and an `Int` for a plural message's count (`%#@count@`), whose CLDR plural form for the language shown
  /// comes from the String Catalog.
  public func shared(_ key: String, _ arguments: any CVarArg...) -> String {
    format(lookup(key, table: "Shared") ?? key, arguments)
  }

  /// A string only the app has, its arguments filled as `shared(_:_:)` fills them.
  public func app(_ key: String, _ arguments: any CVarArg...) -> String {
    format(lookup(key, table: "Localizable") ?? key, arguments)
  }

  /// `shared(_:_:)` for arguments held as an array.
  public func shared(_ key: String, arguments: [any CVarArg]) -> String {
    format(lookup(key, table: "Shared") ?? key, arguments)
  }

  /// `app(_:_:)` for arguments held as an array.
  public func app(_ key: String, arguments: [any CVarArg]) -> String {
    format(lookup(key, table: "Localizable") ?? key, arguments)
  }

  /// A shared string whose values are held by name (a login question's `params`), each placed where the message
  /// names it: the names of a message's arguments, in order, come from the generated `SharedArguments.json`. Each
  /// value is isolated in its own direction (`isolated`), except a plural message's `count`, passed as the number that
  /// picks its form (`isPlural`); another message's `{count}` is written in the language's digits. A value the message
  /// names but `values` lacks stays as its placeholder (`{name}`), as the desktop window's `format` leaves it: the
  /// caller has no other words to fall back on. `message`, wording a daemon failure, passes over such a message
  /// instead, since the daemon's own English is there to fall back on. A message that takes no argument is shown as it
  /// is.
  public func shared(_ key: String, named values: [String: String]) -> String {
    shared(
      key,
      values: values.reduce(into: [String: any CVarArg]()) { shaped, entry in
        if entry.key == "count", let count = Int(entry.value) {
          shaped[entry.key] = isPlural(key) ? count : count.formatted(.number.locale(locale))
        } else {
          shaped[entry.key] = isolated(entry.value)
        }
      })
  }

  /// A shared string filled with values already shaped for display, by name (see `NamedArguments`).
  /// A word of the daemon's host a value is given as is filled from the host (`hostWord`).
  func shared(_ key: String, values: [String: any CVarArg]) -> String {
    var values = values
    for name in sharedArgumentNames(key) where values[name] == nil {
      if let word = hostWord(name) { values[name] = word }
    }
    return shared(key, arguments: NamedArguments.ordered(sharedArgumentNames(key), values))
  }

  /// The host's operating system as a variant rule names it (`DaemonVariantRule`), macOS while none is announced or for
  /// one this build does not know.
  var hostOS: String {
    switch host?.os {
    case .linux?: "linux"
    case .windows?: "windows"
    default: DaemonWording.defaultOS
    }
  }

  /// The text of a placeholder that names a word of the daemon's host (`{osName}`, `{trash}`, `{hostSettingsIn}`) in
  /// the language shown, from the host fact the generator says it is read from and what the host announced of it, as
  /// the generator wrote each word's forms (`HostWords.json`); nil for any other placeholder. A fact the daemon did not
  /// announce, or announced as a value this build does not know, is macOS's.
  func hostWord(_ name: String) -> String? {
    guard let fact = Self.hostWords.facts[name],
      let words = Self.hostWords.words[language]?[name] ?? Self.hostWords.words["en"]?[name]
    else { return nil }
    switch fact {
    case .os: return words[hostOS]
    case .trash: return words[host?.trash == .recycleBin ? "recycleBin" : "trash"]
    case .settings: return words[host?.settings == .settings ? "settings" : "systemSettings"]
    }
  }

  /// The words of the daemon's host as the generator wrote them: the host fact each is read from, and per language,
  /// name and announced value, its text.
  struct HostWords: Decodable {
    enum Fact: String, Decodable { case os, trash, settings }
    var facts: [String: Fact] = [:]
    var words: [String: [String: [String: String]]] = [:]
  }

  private static let hostWords: HostWords = {
    guard let url = Bundle.main.url(forResource: "HostWords", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let words = try? JSONDecoder().decode(HostWords.self, from: data)
    else { return HostWords() }
    return words
  }()

  /// `text` kept in its own direction inside a sentence of another (first-strong isolates, `isolate()` in the desktop
  /// window): every value that can carry left-to-right content (a name, a path, a version, a command, a branch, a
  /// host) where it is substituted into a sentence ("Text direction" in `docs/conventions/ui-accessibility.md`). A
  /// string that is matched, sorted, keyed or searched is never isolated, nor a number or date a formatter wrote in the
  /// interface's language.
  public func isolated(_ text: String) -> String { "\u{2068}\(text)\u{2069}" }

  /// `items` as one phrase in the language shown ("A, B and C", `ListWording`), each item isolated in its own
  /// direction.
  public func isolatedList(_ items: [String]) -> String {
    ListWording.joined(items.map(isolated), locale: locale)
  }

  /// `bytes` as a size in the language shown, as the desktop window's `formatFileSize` writes one: in decimal units
  /// (1 kB = 1,000 bytes), up to gigabytes, with one fraction digit at most, rounded half away from zero, and a count of
  /// bytes with the unit written in full ("0 bytes"). Every size the app shows is written here: a file's, a download's,
  /// a process's memory.
  public func size(_ bytes: Int) -> String {
    let units: [UnitInformationStorage] = [.bytes, .kilobytes, .megabytes, .gigabytes]
    var value = Double(bytes)
    var unit = 0
    while value >= 1000, unit < units.count - 1 {
      value /= 1000
      unit += 1
    }
    let digits = unit == 0 ? 0...0 : 0...1
    return Measurement(value: value, unit: units[unit])
      .formatted(
        .measurement(
          width: unit == 0 ? .wide : .abbreviated, usage: .asProvided,
          numberFormatStyle: .number.precision(.fractionLength(digits)).rounded(rule: .toNearestOrAwayFromZero)
        ).locale(locale))
  }

  /// `value` written in the digits and grouping of the language shown, for a count substituted into a message that
  /// takes it as text (one with no form per count).
  public func number(_ value: Int) -> String {
    value.formatted(.number.locale(locale))
  }

  /// A count as a count badge shows it (the desktop window's `RailCountBadge`): `number`, and past 99 the overflow
  /// label, isolated left to right: a number followed by a sign, which reads in that order in any language and would
  /// come out as "+99" in a right-to-left one.
  public func countBadge(_ count: Int) -> String {
    count > 99 ? "\u{2066}\(shared("rail.countBadgeOverflow"))\u{2069}" : number(count)
  }

  /// Phrases told together where no sentence joins them (a name and a mark VoiceOver reads as one value), in the
  /// language's narrow list form ("repo, git"), as the desktop window's `joinPhrases` writes them: never with "and".
  public func phrases(_ items: [String]) -> String {
    items.filter { !$0.isEmpty }.formatted(.list(type: .and, width: .narrow).locale(locale))
  }

  /// Whole sentences said one after another, joined by the language's separator (`common.sentenceSeparator`: a space,
  /// or none after 。), never a hard-coded space.
  public func sentences(_ parts: [String]) -> String {
    parts.filter { !$0.isEmpty }.joined(separator: shared("common.sentenceSeparator"))
  }

  /// A navigation path named in running text (Settings > Memory), as the desktop window's `pathText` writes it: the
  /// steps, each a name already in the language shown and kept in its own direction, joined by ` > `, the whole one
  /// isolate so it stands as one value in the sentence around it.
  public func pathText(_ steps: [String]) -> String {
    isolated(steps.map(isolated).joined(separator: " > "))
  }

  /// The names of the arguments the shared message `key` takes, in order; none for a message that takes none.
  public func sharedArgumentNames(_ key: String) -> [String] {
    Self.argumentNames[key] ?? []
  }

  /// The names of each shared message's arguments, in order, as the generator wrote them.
  private static let argumentNames: [String: [String]] = {
    guard let url = Bundle.main.url(forResource: "SharedArguments", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let names = try? JSONDecoder().decode([String: [String]].self, from: data)
    else { return [:] }
    return names
  }()

  /// Whether the shared message `key` has a form per count (`%#@count@`), whose `count` is then passed as a number.
  public func isPlural(_ key: String) -> Bool {
    Self.pluralMessages.contains(key)
  }

  /// The shared messages with a form per count, as the generator listed them.
  private static let pluralMessages: Set<String> = {
    guard let url = Bundle.main.url(forResource: "PluralMessages", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let keys = try? JSONDecoder().decode([String].self, from: data)
    else { return [] }
    return Set(keys)
  }()

  /// Whether the shared table has `key`, in any language.
  public func hasShared(_ key: String) -> Bool {
    lookup(key, table: "Shared") != nil
  }

  private func lookup(_ key: String, table: String) -> String? {
    let missing = "\u{0}"
    for path in [bundlePath, englishPath] {
      guard let path, let bundle = Bundle(path: path) else { continue }
      let value = bundle.localizedString(forKey: key, value: missing, table: table)
      if value != missing { return value }
    }
    let value = Bundle.main.localizedString(forKey: key, value: missing, table: table)
    return value == missing ? nil : value
  }

  /// `format` filled with `arguments` for the language shown. The format is the localized string object the bundle
  /// returned, which carries the plural variations of a `%#@…@` substitution, so it is passed on as it is.
  private func format(_ format: String, _ arguments: [any CVarArg]) -> String {
    guard !arguments.isEmpty else { return format }
    return String(format: format, locale: locale, arguments: arguments)
  }
}

extension EnvironmentValues {
  @Entry public var localizer: Localizer = .system
}

/// Filling a shared message from values held by name: the String Catalog numbers its arguments, and the generated
/// `SharedArguments.json` names them in that order.
enum NamedArguments {
  /// The arguments for a message whose arguments are `names`, in order, from `values`: a name with no value stays as
  /// the placeholder it was (`{name}`), as the desktop window leaves it.
  static func ordered(_ names: [String], _ values: [String: any CVarArg]) -> [any CVarArg] {
    names.map { values[$0] ?? "{\($0)}" }
  }
}

extension Localizer {
  /// Where a session is, worded, for a toast's title and a notification's line: a project's name as it is, or the
  /// phrase for a project or console the store does not hold, or for a console's console session. `inSentence`
  /// isolates the name for a sentence it is substituted into; the phrases isolate the console's name themselves.
  func sessionLocation(_ location: SessionLocation, inSentence: Bool = false) -> String {
    switch location {
    case .name(let name): inSentence ? isolated(name) : name
    case .unknownProject: shared("session.location.project")
    case .consoleSession(let console): shared("session.location.consoleSession", isolated(console))
    case .ownConsoleSession: shared("session.location.ownConsoleSession")
    }
  }
}

extension Localizer {
  /// A duration in seconds in words ("10 minutes"), in the largest unit that holds it in whole numbers, as the desktop
  /// window's `timeoutWords` gives a script's timeout.
  func timeoutWords(_ seconds: Int) -> String {
    let parts = TaskScriptRules.timeoutParts(seconds)
    return duration(parts.value, parts.unit)
  }

  /// The hours of a catch-up window in words ("1 hour", "24 hours", "3 days"): whole days only above 24 hours, hours
  /// otherwise, as the desktop window's `catchUpWindowWords` gives it.
  func catchUpWindowWords(_ hours: Int) -> String {
    let days = hours > 24 && hours % 24 == 0
    var calendar = Calendar(identifier: .gregorian)
    calendar.locale = locale
    let formatter = DateComponentsFormatter()
    formatter.calendar = calendar
    formatter.unitsStyle = .full
    formatter.allowedUnits = days ? .day : .hour
    var components = DateComponents()
    if days { components.day = hours / 24 } else { components.hour = hours }
    return formatter.string(from: components) ?? "\(hours)"
  }

  /// `value` of `unit` in words ("90 seconds"), as the language shown writes it.
  func duration(_ value: Int, _ unit: TimeoutUnit) -> String {
    let measured: UnitDuration =
      switch unit {
      case .seconds: .seconds
      case .minutes: .minutes
      case .hours: .hours
      }
    return Measurement(value: Double(value), unit: measured)
      .formatted(.measurement(width: .wide, usage: .asProvided, numberFormatStyle: .number).locale(locale))
  }
}
