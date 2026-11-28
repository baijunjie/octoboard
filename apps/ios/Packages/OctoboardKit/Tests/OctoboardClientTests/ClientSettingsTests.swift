import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

@MainActor
@Suite struct ClientSettingsTests {
  @Test func anEmptyStorageGivesTheDefaults() {
    let store = ClientSettingsStore(storage: MemoryStorage())
    #expect(store.settings == ClientSettings())
    #expect(store.settings.language == nil)
    #expect(store.settings.theme == .system)
    #expect(store.settings.accent == .blue)
    #expect(store.settings.conversationFontSize == 15)
    #expect(store.settings.markdownStyle == .tailwind)
    #expect(store.settings.terminalFontSize == 15)
    #expect(store.settings.sessionOrder == .standard)
    #expect(store.settings.appLock == false)
  }

  @Test func aChangeIsKeptForTheNextLaunch() {
    let storage = MemoryStorage()
    let store = ClientSettingsStore(storage: storage)
    store.settings.language = "zh-TW"
    store.settings.theme = .dark
    store.settings.accent = .purple
    store.settings.conversationFontSize = 22
    store.settings.markdownStyle = .latex
    store.settings.terminalFontSize = 20
    store.settings.sessionOrder.inactiveProjects = .used
    store.settings.appLock = true

    let next = ClientSettingsStore(storage: storage)
    #expect(next.settings.language == "zh-TW")
    #expect(next.settings.theme == .dark)
    #expect(next.settings.accent == .purple)
    #expect(next.settings.conversationFontSize == 22)
    #expect(next.settings.markdownStyle == .latex)
    #expect(next.settings.terminalFontSize == 20)
    #expect(next.settings.sessionOrder.inactiveProjects == .used)
    #expect(next.settings.appLock)

    next.settings.language = nil
    let system = ClientSettingsStore(storage: storage)
    #expect(system.settings.language == nil)
    #expect(system.settings.appLock)
  }

  @Test(arguments: ["messages", "conversation", "terminal"])
  func legacySessionViewLeavesEveryOtherSettingIntact(view: String) throws {
    let storage = MemoryStorage()
    let saved: [String: Any] = [
      "sessionView": view,
      "theme": "dark", "accent": "purple", "conversationFontSize": 22,
      "markdownStyle": "github", "terminalFontSize": 20,
      "sessionOrder": ["sessions": "started", "activeProjects": "name", "inactiveProjects": "used"],
      "appLock": true,
    ]
    storage.set(try JSONSerialization.data(withJSONObject: saved), forKey: ClientSettingsStore.storageKey)

    var expected = ClientSettings()
    expected.theme = .dark
    expected.accent = .purple
    expected.conversationFontSize = 22
    expected.markdownStyle = .github
    expected.terminalFontSize = 20
    expected.sessionOrder = .init(sessions: .started, activeProjects: .name, inactiveProjects: .used)
    expected.appLock = true
    let store = ClientSettingsStore(storage: storage)
    #expect(store.settings == expected)

    expected.accent = .green
    store.settings.accent = .green
    #expect(ClientSettingsStore(storage: storage).settings == expected)
    let data = try #require(storage.data(forKey: ClientSettingsStore.storageKey))
    let rewritten = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(rewritten["sessionView"] == nil)
  }

  @Test func theFontSizeIsHeldToItsRange() {
    let store = ClientSettingsStore(storage: MemoryStorage())
    store.settings.terminalFontSize = 40
    #expect(store.settings.terminalFontSize == 24)
    store.settings.terminalFontSize = 2
    #expect(store.settings.terminalFontSize == 10)
    store.resetTerminalFontSize()
    #expect(store.settings.terminalFontSize == 15)
  }

  @Test func aValueThisBuildDoesNotKnowTakesItsDefaultAndLeavesTheOthers() {
    let storage = MemoryStorage()
    let stored: [String: Any] = [
      "language": "unknown", "theme": "sepia", "markdownStyle": "github", "terminalFontSize": 99,
      "sessionOrder": ["sessions": "started", "activeProjects": "colour"], "appLock": "yes", "future": 1,
    ]
    storage.set(try? JSONSerialization.data(withJSONObject: stored), forKey: ClientSettingsStore.storageKey)
    let settings = ClientSettingsStore(storage: storage).settings
    #expect(settings.language == nil)
    #expect(settings.theme == .system)
    #expect(settings.markdownStyle == .github)
    #expect(settings.terminalFontSize == 24)
    #expect(settings.conversationFontSize == 24)
    #expect(settings.sessionOrder.sessions == .started)
    #expect(settings.sessionOrder.activeProjects == .status)
    #expect(settings.sessionOrder.inactiveProjects == .name)
    #expect(settings.appLock == false)
  }

  @Test func unreadableDataGivesTheDefaults() {
    let storage = MemoryStorage()
    storage.set(Data("not json".utf8), forKey: ClientSettingsStore.storageKey)
    #expect(ClientSettingsStore(storage: storage).settings == ClientSettings())
  }

  @Test func settingTheSameValueWritesNothing() {
    final class Counting: ClientSettingsStorage, @unchecked Sendable {
      var writes = 0
      func data(forKey key: String) -> Data? { nil }
      func set(_ data: Data?, forKey key: String) { writes += 1 }
    }
    let storage = Counting()
    let store = ClientSettingsStore(storage: storage)
    store.settings.theme = .system
    #expect(storage.writes == 0)
    store.settings.theme = .light
    #expect(storage.writes == 1)
  }
}

@MainActor
@Suite struct SettingsWriteGuardTests {
  @Test func aWriteNamesTheVersionsItWasBasedOn() {
    let guardian = SettingsWriteGuard()
    let base = guardian.begin(["keep_awake", "unversioned"], versions: ["keep_awake": 3])
    #expect(base == ["keep_awake": 3])
  }

  @Test func aSecondPressIsDroppedUntilTheStoreMovesOn() {
    let guardian = SettingsWriteGuard()
    #expect(guardian.begin(["keep_awake"], versions: ["keep_awake": 3]) != nil)
    #expect(guardian.begin(["keep_awake"], versions: ["keep_awake": 3]) == nil)
    #expect(guardian.begin(["auto_pull_repositories"], versions: ["keep_awake": 3]) != nil)
    #expect(guardian.begin(["keep_awake"], versions: ["keep_awake": 4]) == ["keep_awake": 4])
  }

  @Test func aFailedWriteCanBePressedAgainAtOnce() {
    let guardian = SettingsWriteGuard()
    _ = guardian.begin(["keep_awake"], versions: ["keep_awake": 3])
    guardian.failed(["keep_awake"])
    #expect(guardian.begin(["keep_awake"], versions: ["keep_awake": 3]) != nil)
  }
}

@Suite struct SettingsSearchTests {
  /// A text as its key, followed by its arguments' own texts.
  private func text(_ text: SettingsText) -> String {
    switch text {
    case .shared(let key, let arguments), .app(let key, let arguments):
      ([key] + arguments.map(self.text)).joined(separator: " ")
    case .verbatim(let value): value
    }
  }

  /// A daemon that offers every row a section can show.
  private let context = SettingsSearchContext(settings: nil, keepAwake: false, updatesItself: false)

  @Test func everyWordMustBeFound() {
    let found = SettingsSearch.matches(
      ["settings.git", "autopull"], context: context, locale: Locale(identifier: "en"), text: text)
    #expect(found.ids[.git] == ["auto_pull_repositories"])
    #expect(found.groups[.git] == [.shared("settings.git.group.repository")])
    #expect(found.ids.count == 1)
  }

  @Test func aSectionNameFindsEveryRowOfIt() {
    let found = SettingsSearch.matches(
      ["settings.section.agentpermissions"], context: context, locale: Locale(identifier: "en"), text: text)
    #expect(found.ids[.agentBehavior]?.count == 9)
  }

  @Test func aRowTheSectionDoesNotShowIsNotFound() {
    let found = SettingsSearch.matches(
      ["keepawake"], context: context, locale: Locale(identifier: "en"), text: text)
    #expect(found.ids[.general] == nil)
    let held = SettingsSearchContext(settings: nil, keepAwake: true, updatesItself: false)
    #expect(
      SettingsSearch.matches(["keepawake"], context: held, locale: Locale(identifier: "en"), text: text).ids[.general]
        == ["keep_awake"])
  }

  @Test func theExtensionsSectionSitsBetweenMemoryAndGitAndIsFoundByItsTabs() throws {
    let all = SettingsSection.allCases
    let memory = try #require(all.firstIndex(of: .memory))
    #expect(all[memory + 1] == .extensions && all[memory + 2] == .git)
    #expect(SettingsSection.extensions.label == .shared("settings.section.extensions"))
    #expect(SettingsSection.extensions.isListed(context))
    let found = SettingsSearch.matches(
      ["settings.extensions.tab.connectors"], context: context, locale: Locale(identifier: "en"), text: text)
    #expect(found.ids[.extensions] == ["extensions.library"] && found.ids.count == 1)
  }

  @Test func sectionsTheDaemonDoesNotOfferAreNotListed() {
    #expect(!SettingsSection.updates.isListed(context))
    #expect(
      SettingsSection.updates.isListed(
        SettingsSearchContext(settings: nil, keepAwake: false, updatesItself: true)))
  }

  @Test func aboutsDescriptionsAreFilledWithTheAppsValues() {
    let context = SettingsSearchContext(
      settings: nil, keepAwake: false, updatesItself: false,
      about: SettingsAbout(license: "Apache-2.0", copyrightYear: "2026", author: "Jane Doe"))
    let find = { (words: [String]) in
      SettingsSearch.matches(words, context: context, locale: Locale(identifier: "en"), text: text).ids[.about]
    }
    #expect(find(["apache-2.0"]) == ["about.license"])
    #expect(find(["2026", "jane"]) == ["about.copyright"])
  }

  @Test func aboutShowsTheDescriptionsTheIndexMatches() {
    let about = SettingsAbout(license: "MIT", copyrightYear: "2026", author: "Jane Doe")
    let context = SettingsSearchContext(
      settings: nil, keepAwake: false, updatesItself: false, about: about)
    let entries = Dictionary(
      uniqueKeysWithValues: SettingsSearch.index(.about, context: context).map { ($0.id, $0.descriptions) })
    #expect(entries["about.license"] == [about.licenseDescription])
    #expect(entries["about.copyright"] == [about.copyrightDescription])
    #expect(
      about.copyrightDescription
        == .shared("settings.about.copyright.description", [.verbatim("2026"), .verbatim("Jane Doe")]))
  }

  @Test func theQueryIsSplitIntoFoldedWords() {
    #expect(SettingsSearch.words("  Keep  AWAKE ", locale: Locale(identifier: "en")) == ["keep", "awake"])
  }

  @Test func everySwitchWritesItsOwnField() throws {
    for field in DaemonSwitch.allCases {
      let data = try JSONEncoder().encode(field.change(true))
      let object = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
      #expect(object.keys.sorted() == [field.rawValue], "\(field)")
    }
  }
}

/// The search index of Settings holds the desktop window's ids and groups (`settingsSearch.ts`), for what a remote
/// client shows.
/// The app's search index as `apps/ios/scripts/settings-search-index.json` lists it, which
/// `settings-search-index.test.mjs` checks against the desktop window's own index.
@Suite struct SettingsIndexParityTests {
  private struct Listed: Decodable {
    var sections: [String: String?]
    var entries: [String: [String: String?]]
  }

  private func listed() throws -> Listed {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/settings-search-index.json")
    return try JSONDecoder().decode(Listed.self, from: Data(contentsOf: file))
  }

  /// The key of a group as the desktop names it.
  private func groupKey(_ text: SettingsText?) -> String? {
    switch text {
    case .shared(let key, _)?: key
    default: nil
    }
  }

  @Test func theListedEntriesAreTheIndexOfEverySection() throws {
    let listed = try listed()
    #expect(Set(listed.sections.keys) == Set(SettingsSection.allCases.map(\.rawValue)))
    for section in SettingsSection.allCases {
      var held: [String: String?] = [:]
      for entry in SettingsSearch.index(section) { held[entry.id] = groupKey(entry.group) }
      #expect(held == listed.entries[section.rawValue], "\(section)")
    }
  }
}
