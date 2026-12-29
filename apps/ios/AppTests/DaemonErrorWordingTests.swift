import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import Octoboard
@testable import OctoboardFeatures

/// The isolates `Localizer.isolated` wraps a value in.
private let isolates: Set<Character> = ["\u{2068}", "\u{2069}"]

/// `text` without the isolates around its values, to compare with a sentence as read.
private func plain(_ text: String) -> String { String(text.filter { !isolates.contains($0) }) }

/// The names of each shared message's arguments, as the bundle holds them.
private let argumentNames: [String: [String]] = {
  guard let url = Bundle.main.url(forResource: "SharedArguments", withExtension: "json"),
    let data = try? Data(contentsOf: url),
    let names = try? JSONDecoder().decode([String: [String]].self, from: data)
  else { return [:] }
  return names
}()

/// A provider's own code the bundle words with values of its own, taken from the bundle's tables rather than named, and
/// the provider it belongs to.
private let providerCode: (key: String, provider: String, names: [String])? = {
  argumentNames.keys.sorted().lazy.compactMap { key -> (String, String, [String])? in
    let parts = key.split(separator: ".").map(String.init)
    guard parts.count == 3, parts[0] == "provider", parts[2] != "label", let names = argumentNames[key],
      !names.isEmpty, !names.contains("count")
    else { return nil }
    return (key, parts[1], names)
  }.first
}()

/// The words of a daemon failure and the shared messages whose values are held by name, as the screens show them: the
/// variant its cause selects, else the app's wording of its code, else the code's summary, else the daemon's own
/// English message, with each value shown as the desktop shows it.
@Suite struct DaemonErrorWordingTests {
  private let english = Localizer(language: "en")

  @Test func skippedSummaryUsesTheTotalAndFallsBackWithoutAKnownKindAndPositiveCount() {
    let fallback = "Some skills, agents or commands were left out of this session."
    let cases: [([String: String], String)] = [
      (["kind": "skill", "count": "1"], "1 skill was left out of this session."),
      (["kind": "agent", "count": "2"], "2 agents were left out of this session."),
      (["kind": "command", "count": "3"], "3 commands were left out of this session."),
      (["kind": "mixed", "count": "6", "more": "2"], "6 skills, agents or commands were left out of this session."),
      (["kind": "future", "count": "1"], fallback), (["count": "1"], fallback), (["kind": "skill"], fallback),
      (["kind": "agent", "count": "0"], fallback), (["kind": "command", "count": "01"], fallback),
      (["kind": "mixed", "count": String(repeating: "9", count: 32)], fallback),
    ]
    for (params, expected) in cases {
      let notice = ControlOutput.StandingNotice(code: "items_skipped", params: params, message: "Fallback", at: 1)
      #expect(StandingNoticeText.summary(notice, StandingNoticeWords.of(english)) == expected)
      #expect(StandingNoticeWords.announcement(notice, english) == expected)
    }
  }

  @Test func repeatedNamesExplainDistinctSourcesAndOnlySuggestSwitchingFromTheLibrary() throws {
    let library = ControlOutput.ItemSource(place: .library)
    let plugin = ControlOutput.ItemSource(place: .library, plugin: "Toolkit")
    let user = ControlOutput.ItemSource(place: .user, agent: "Codex")
    let project = ControlOutput.ItemSource(place: .project, agent: "Claude Code")
    let unknown = ControlOutput.ItemSource(place: .unrecognized("future"))
    let notice = ControlOutput.StandingNotice(
      code: "items_skipped", params: ["kind": "skill", "count": "1", "agent": "Codex"], message: "Fallback", at: 1,
      skipped: [.init(kind: .skill, name: "commit", reason: .nameRepeated, source: project, kept: plugin)])
    let guidance = "To use the one left out, turn off the one in use, then restart the session."
    let origin = try #require(SkippedItems(notice, english)?.rows.first?.origin)
    #expect(
      origin.lines.map(plain) == [
        "In use: Toolkit plugin (Octoboard extensions)", "Left out: Claude Code project configuration", guidance,
      ])
    #expect(origin.lines[0].contains(english.isolated("Toolkit")))
    #expect(
      plain(StandingNoticeWords.announcement(notice, english))
        == "1 skill was left out of this session. commit: Another one in this session has the same name, "
        + "and only one of them can be used. Source of the one in use: Toolkit plugin (Octoboard extensions). "
        + "Source of the one left out: Claude Code project configuration. " + guidance)

    func repeated(_ source: ControlOutput.ItemSource?, _ kept: ControlOutput.ItemSource?) -> SkippedItems.Origin? {
      SkippedItems.Origin(
        .init(kind: .skill, name: "commit", reason: .nameRepeated, source: source, kept: kept), english)
    }
    #expect(repeated(library, library)?.lines.last == guidance)
    #expect(
      repeated(library, user)?.lines.map(plain) == [
        "In use: Codex user configuration", "Left out: Octoboard extensions",
      ])
    #expect(repeated(library, user)?.announcement.count == 1)
    #expect(repeated(plugin, plugin)?.lines.map(plain) == ["From: Toolkit plugin (Octoboard extensions)"])
    #expect(repeated(user, user)?.announcement.isEmpty == true)
    #expect(repeated(user, unknown)?.lines.map(plain) == ["From: Codex user configuration"])
    #expect(repeated(unknown, library) == nil)
    #expect(repeated(nil, library) == nil)
    let ordinary = SkippedItems.Origin(
      .init(
        kind: .agent, name: "review", reason: .unreadable,
        source: .init(place: .user, agent: "Codex", plugin: "Tools")), english)
    #expect(ordinary?.lines.map(plain) == ["From: Tools plugin (Codex)"])
    #expect(ordinary?.announcement.isEmpty == true)
  }

  @Test func skippedItemsShareTheDesktopWordingAndSpeakNamesAndReasonsInOrder() throws {
    let notice = ControlOutput.StandingNotice(
      code: "items_skipped", params: ["agent": "Codex", "more": "2"], message: "Fallback", at: 1,
      skipped: [
        .init(kind: .skill, name: "commit", reason: .nameRepeated),
        .init(kind: .command, name: "commit", reason: .nameTaken),
        .init(kind: .agent, name: "review", reason: .holdsNameTaken, other: "check"),
        .init(kind: .unrecognized("new"), name: "preview", reason: .unrecognized("new"), detail: "Denied"),
      ])
    let items = try #require(SkippedItems(notice, english))
    #expect(items.rows.map(\.kind) == ["Skill", "Command", "Agent", nil])
    #expect(items.rows.last?.detail == "Denied")
    #expect(items.rows[1].reason.contains(english.isolated("Codex")))
    #expect(items.rows[2].reason.contains(english.isolated("check")))
    #expect(
      plain(StandingNoticeWords.announcement(notice, english))
        == "Some skills, agents or commands were left out of this session. commit: "
        + "Another one in this session has the same name, and only one of them can be used. "
        + "commit: Codex or the project already has one with this name. "
        + "review: It contains the skill check, whose name is already in use. "
        + "preview: It was left out of this session. Others left out: 2")
    var unknown = notice
    unknown.code = "future_notice"
    #expect(StandingNoticeWords.announcement(unknown, english) == "Fallback")
  }

  /// The app's facts with `issueURL` as the address an unexpected failure is reported at.
  private func info(_ issueURL: String) -> AppInfo {
    AppInfo(
      name: "Octoboard", version: "1.0.0", websiteURL: "", repositoryURL: "", issueURL: issueURL, license: "",
      copyrightYear: "", author: "")
  }

  /// A provider the bundle has a label for, and that label.
  private var provider: (id: String, label: String) {
    get throws {
      let code = try #require(providerCode)
      return (code.provider, english.shared("provider.\(code.provider).label"))
    }
  }

  @Test func aCodeTheAppWordsIsShownInTheAppsWords() {
    let error = DaemonError(code: "agent_order_invalid", message: "the daemon's own text")
    #expect(english.message(error) == "The added agents changed meanwhile, so this order could not be saved.")
  }

  @Test func aCodeWithOnlyASummaryIsShownByItsSummary() {
    let error = DaemonError(code: "pull_merge_conflict", params: ["unrelated": "x"], message: "the daemon's own text")
    #expect(
      english.message(error)
        == "Merging the upstream into this branch causes conflicts, so the merge was cancelled and nothing changed.")
  }

  @Test func aMessageMissingAValueGivesWayToTheSummaryBeforeTheDaemonsText() throws {
    let (id, label) = try provider
    // `login_failed` names the agent and what it reported; its summary names only the agent.
    let error = DaemonError(code: "login_failed", params: ["agent": id], message: "the daemon's own text")
    #expect(plain(english.message(error)) == "\(label) could not log in.")
    let full = DaemonError(code: "login_failed", params: ["agent": id, "detail": "EOF"], message: "x")
    #expect(plain(english.message(full)) == "\(label) reported: EOF")
  }

  @Test func anAgentValueIsShownByItsLabelAndTheOthersAreFilledByName() throws {
    let (id, label) = try provider
    let sign = DaemonError(code: "account_sign_in_unconfirmed", params: ["agent": id, "account": "Work"], message: "x")
    // The message names the account first and the agent second, whatever order the params arrive in.
    #expect(plain(english.message(sign)).hasPrefix("Work (\(label)) was last read as logged out"))
    // An agent the app has no label for is shown by the name the daemon sent.
    let other = DaemonError(code: "agent_cli_update_failed", params: ["agent": "mystery"], message: "x")
    #expect(plain(english.message(other)).hasPrefix("Updating mystery failed."))
  }

  @Test func theDefaultAccountIsShownByItsLocalizedName() {
    let japanese = Localizer(language: "ja")
    let sign = DaemonError(
      code: "account_sign_in_unconfirmed", params: ["agent": "a", "account": "Default"], message: "x")
    let name = japanese.shared("settings.accounts.defaultName")
    #expect(name != "Default")
    #expect(japanese.message(sign).contains(name))
    #expect(!japanese.message(sign).contains("Default"))
    // Another account keeps its own name, even one that only looks like it.
    let other = DaemonError(
      code: "account_sign_in_unconfirmed", params: ["agent": "a", "account": "Defaults"], message: "x")
    #expect(japanese.message(other).contains("Defaults"))
  }

  @Test func aUsedUpAccountsRefusalNamesItsWindowAndWhenItResets() throws {
    let providers = try JSONDecoder().decode(
      [ControlOutput.ProviderInfo].self,
      from: JSONSerialization.data(withJSONObject: [ProtocolFixtures.provider(id: "claude", label: "Claude Code")]))
    let english = Localizer(language: "en", providers: providers)
    let resetsAt = Int(Date().timeIntervalSince1970 * 1000) + 2 * 3_600_000 + 30 * 60_000
    let params = [
      "account": "Work", "agent": "Claude Code", "window": "session", "window_kind": "session",
      "window_minutes": "300", "model_weekly": "false", "resets_at": String(resetsAt),
    ]
    let refusal = DaemonError(code: "account_quota_exhausted", params: params, message: "the daemon's own text")
    let sentence = plain(english.message(refusal))
    #expect(sentence.hasPrefix("Work (Claude Code) cannot run a session because it has reached its session limit."))
    #expect(sentence.contains("It resets in 2h"))
    // Without the structured params the window is named by the daemon's English name.
    var bare = params
    bare["window_kind"] = nil
    bare["resets_at"] = nil
    bare["window"] = "5h"
    let named = plain(english.message(DaemonError(code: "account_quota_exhausted", params: bare, message: "x")))
    #expect(named == "Work (Claude Code) cannot run a session because it has reached its 5h limit.")
  }

  @Test func aRefusalForWantOfAUsableAccountListsWhyEachWasPassedOver() {
    let listed = """
      [{"agent": "Claude Code", "account": "Default", "cause": "disabled"},
       {"agent": "Claude Code", "account": "Work", "cause": "not_signed_in"},
       {"agent": "Codex", "account": "A", "cause": "quota_exhausted"},
       {"agent": "Codex", "account": "B", "cause": "sharing_in_progress"},
       {"agent": "Codex", "account": "C", "cause": "a_newer_cause"}]
      """
    let refusal = DaemonError(code: "no_usable_account", params: ["accounts": listed], message: "own")
    let sentence = plain(english.message(refusal))
    #expect(sentence.hasPrefix("No account can run a session: "))
    for phrase in [
      "\(english.shared("settings.accounts.defaultName")) (Claude Code) is disabled",
      "Work (Claude Code) is not logged in", "A (Codex) has reached its usage limit",
      "B (Codex) is having its sharing changed", "C (Codex) cannot be used",
    ] {
      #expect(sentence.contains(phrase), "\(phrase)")
    }
    // A list that does not name each account leaves the refusal to the daemon's own words.
    for accounts in ["nonsense", "[]", #"[{"agent": "Codex"}]"#, #"[{"agent": "Codex", "cause": "disabled"}]"#] {
      let malformed = DaemonError(code: "no_usable_account", params: ["accounts": accounts], message: "own")
      #expect(english.message(malformed) == "own")
    }
  }

  @Test func aSurfaceWithRoomListsWhatWasPassedOverAndANotificationOnlySummarizesIt() {
    let listed = """
      [{"agent": "Claude Code", "account": "Work", "cause": "not_signed_in"},
       {"agent": "Codex", "cause": "agent_not_installed"}]
      """
    let refusal = DaemonError(code: "no_usable_account", params: ["accounts": listed], message: "own")
    let summary = english.shared("daemon.no_usable_account.summary")
    #expect(
      plain(english.listedSentence(refusal))
        == "\(summary)\nWork (Claude Code) is not logged in\nCodex is not installed")
    #expect(english.briefMessage(refusal) == summary)
    #expect(plain(english.message(refusal)).contains("Codex is not installed"))
    let other = DaemonError(code: "resume_id_invalid", message: "x")
    #expect(english.listedSentence(other) == english.sentence(other))
    #expect(english.briefMessage(other) == english.message(other))
  }

  @Test func aRunsActionableFailureSaysItsRemedyAndWhereAccountsAre() {
    for (code, recovery) in [
      ("no_usable_account", "noUsableAccount"), ("account_not_signed_in", "accountNotSignedIn"),
      ("account_quota_exhausted", "quotaUsedUp"), ("account_disabled", "accountDisabled"),
    ] {
      let lines = english.runGuidance(DaemonError(code: code, message: "x"))
      let expected = [english.shared("error.recovery.\(recovery)"), english.app("accounts.configureOnHost")]
      #expect(lines.map(plain) == expected.map(plain), "\(code)")
    }
    // Neither a failure with no remedy nor an unexpected one adds a line.
    for code in ["account_being_removed", "a_newer_code"] {
      #expect(english.runGuidance(DaemonError(code: code, message: "x")).isEmpty, "\(code)")
    }
  }

  @Test func theDesktopsFixedWordsAreFilledInTheMessage() {
    let error = DaemonError(code: "path_not_absolute", params: ["path": "a/b"], message: "x")
    #expect(plain(english.message(error)) == "a/b is not an absolute path. Give the full path, or start it with ~/.")
    let resume = DaemonError(code: "resume_id_invalid", message: "x")
    #expect(!english.message(resume).contains("{"))
  }

  @Test func sizesAndLimitsAreWrittenInTheLanguagesDigits() {
    let error = DaemonError(
      code: "memory_content_too_long", params: ["bytes": "123456", "limit": "100000"], message: "x")
    #expect(english.message(error) == "The content is 123,456 bytes. It can be at most 100,000.")
    let german = Localizer(language: "de")
    #expect(german.message(error).contains("123.456"))
  }

  @Test func aNestedReasonIsWordedThroughItsOwnCode() {
    let worded = DaemonError(
      code: "launch_enhancements_unavailable",
      params: ["agent": "a", "reason": "English reason", "reason_code": "agent_order_invalid"], message: "x")
    let text = english.message(worded)
    #expect(text.hasSuffix("The added agents changed meanwhile, so this order could not be saved."))
    #expect(!text.contains("English reason"))
    // A reason whose code the app does not word is said by the generic sentence, never the daemon's English.
    let unworded = DaemonError(
      code: "launch_enhancements_unavailable",
      params: ["agent": "a", "reason": "English reason", "reason_code": "a_newer_code"], message: "x")
    #expect(english.message(unworded).hasSuffix("Reason: Something unexpected went wrong."))
  }

  @Test func aCauseSelectsItsVariantAndAnUnknownOneTheOtherVariant() {
    func refusal(_ params: [String: String]) -> DaemonError {
      DaemonError(code: "path_link_refused", params: params, message: "the daemon's own text")
    }
    #expect(
      english.message(refusal(["path": "/p", "cause": "unanswered"]))
        == english.shared("daemon.path_link_refused.unanswered", english.isolated("/p")))
    let other = english.shared("daemon.path_link_refused.other", english.isolated("/p"))
    #expect(english.message(refusal(["path": "/p", "cause": "newer"])) == other)
    #expect(english.message(refusal(["path": "/p"])) == other)
    let notice = DaemonError(code: "shell_environment_unavailable", params: ["cause": "daemon"], message: "x")
    #expect(english.message(notice) == english.shared("daemon.shell_environment_unavailable.daemon"))
  }

  @Test func valuesAreIsolatedInTheirOwnDirection() {
    let error = DaemonError(code: "path_not_absolute", params: ["path": "a/b"], message: "x")
    #expect(english.message(error).contains("\u{2068}a/b\u{2069}"))
    let named = english.shared("accountChoice.signedOut.descriptionHint", named: ["name": "Work", "hint": "Run it."])
    #expect(named.contains("\u{2068}Work\u{2069}"))
  }

  @Test func aProvidersOwnCodeUsesItsOwnKey() throws {
    let code = try #require(providerCode)
    let params = Dictionary(uniqueKeysWithValues: code.names.map { ($0, "v-\($0)") })
    let text = english.message(DaemonError(code: code.key, params: params, message: "the daemon's own text"))
    #expect(text != "the daemon's own text")
    for name in code.names where name != "agent" { #expect(text.contains(english.isolated("v-\(name)"))) }
    // The daemon's wording of another provider's code is not borrowed.
    let none = DaemonError(code: "provider.nobody.\(code.key.split(separator: ".")[2])", message: "own")
    #expect(english.message(none) == "Something unexpected went wrong.")
  }

  @Test func aCodeTheAppDoesNotWordIsTheGenericSentenceWithTheDaemonsMessageOnADetailLine() {
    let error = DaemonError(code: "a_code_from_a_newer_daemon", params: ["x": "y"], message: "Something new.")
    #expect(english.message(error) == "Something unexpected went wrong.")
    #expect(english.summary(error) == "Something unexpected went wrong.")
    #expect(english.unwordedText(error) == "Something new.")
    // With no address to report it at, the alert has no guidance to add.
    #expect(english.alertText(error, issueURL: "") == "Something unexpected went wrong.\n\nSomething new.")
    #expect(!english.words(error))
    #expect(english.words(DaemonError(code: "agent_order_invalid", message: "x")))
  }

  @Test func valuesHeldByNameTakeTheirPlacesInTheMessagesOrder() {
    let named = english.shared(
      "accountChoice.signedOut.descriptionHint", named: ["hint": "Run the CLI.", "name": "Work", "extra": "x"])
    #expect(plain(named) == "Account Work is not logged in, so a session cannot use it. Run the CLI.")
    // A value that is missing stays as the placeholder the desktop window leaves, where `message` would fall back.
    let missing = english.shared("accountChoice.signedOut.descriptionHint", named: ["name": "Work"])
    #expect(plain(missing) == "Account Work is not logged in, so a session cannot use it. {hint}")
    #expect(
      english.shared("daemon.agent_order_invalid", named: ["name": "x"])
        == "The added agents changed meanwhile, so this order could not be saved.")
    #expect(english.sharedArgumentNames("accountChoice.signedOut.descriptionHint") == ["name", "hint"])
  }

  @Test func aCountHeldByNamePicksThePluralForm() {
    let one = plain(english.shared("contentSearch.count", named: ["count": "1", "files": "3 files"]))
    let many = plain(english.shared("contentSearch.count", named: ["count": "2", "files": "3 files"]))
    #expect(one.hasPrefix("1 match"))
    #expect(many.hasPrefix("2 matches"))
  }

  @Test func theSignInHintNamesTheDirectoryIsolated() throws {
    let (id, _) = try provider
    let hint = english.signInHint(agent: id, displayedDir: "~/.tool")
    #expect(!hint.isEmpty && !hint.hasPrefix("provider."))
    // A provider with no hint of its own takes the generic sentence, which names the directory.
    let generic = english.signInHint(agent: "nobody", displayedDir: "~/.tool")
    #expect(generic.contains("\u{2068}~/.tool\u{2069}"))
  }

  /// A daemon host as the snapshot announces it.
  private func host(_ os: ControlOutput.HostOsName, trash: ControlOutput.HostTrashName) -> ControlOutput.HostInfo {
    ControlOutput.HostInfo(
      os: os, pathStyle: .unix, fileLinks: true, trash: trash, settings: .settings, keepAwake: true,
      application: false, exportProjects: true)
  }

  @Test func aVariantChosenByAParamOtherThanACauseIsWorded() {
    let error = DaemonError(code: "field_too_long", params: ["field": "name", "limit": "10000"], message: "x")
    #expect(english.message(error) == "Name must be 10,000 characters or fewer.")
  }

  @Test func aVariantChosenByTheDaemonsHostFollowsWhatTheDaemonAnnounced() {
    let error = DaemonError(code: "directory_unreachable", params: ["path": "/srv"], message: "x")
    let mac = english.message(error)
    let linux = Localizer(language: "en", host: host(.linux, trash: .trash)).message(error)
    #expect(plain(linux) == "/srv is not a directory the daemon can reach.")
    #expect(mac != linux)
  }

  @Test func theDaemonHostsWordsAreTheOnesItAnnounced() {
    let error = DaemonError(code: "account_directory_protected", message: "the daemon's own text")
    let mac = english.message(error)
    let windows = Localizer(language: "en", host: host(.windows, trash: .recycleBin))
    #expect(mac.hasSuffix(english.hostWord("trash").map { "\($0)." } ?? "-"))
    #expect(windows.message(error).hasSuffix("\(windows.hostWord("trash") ?? "-")."))
    #expect(windows.hostWord("trash") != english.hostWord("trash"))
    // A form a translation asks for where English has none is filled from the same host.
    let russian = Localizer(language: "ru", host: host(.windows, trash: .recycleBin))
    #expect(russian.message(error).contains(russian.hostWord("trashTo") ?? "-"))
    #expect(!russian.message(error).contains("{"))
    #expect(windows.hostWord("osName") == "Windows")
    #expect(english.hostWord("osName") == "macOS")
    #expect(english.hostWord("path") == nil)
  }

  @Test func aRecordsIdIsLeftToTheDaemonsOwnWords() {
    let error = DaemonError(code: "session_did_not_stop", params: ["session": "s-123"], message: "Work did not stop.")
    #expect(english.message(error) == "Work did not stop.")
  }

  @Test func anAutomaticAccountSwitchNamesTheSessionAndDefaultAccountInTheAppsLanguage() throws {
    let session = try JSONDecoder().decode(
      ControlOutput.Session.self,
      from: JSONSerialization.data(
        withJSONObject: ProtocolFixtures.session(id: "switched-session", workspace: "main", title: "检查字幕")))
    let notice = ControlOutput.StandingNotice(
      code: "account_switched_automatically",
      params: ["agent": "Codex", "from": "Work", "account": "Default", "session": session.id],
      message: "Work (Codex) reached its usage limit, so Octoboard switched this session to Default.", at: 1)
    let localizer = Localizer(language: "zh-CN").forSession(session)
    let words = StandingNoticeWords.of(localizer)
    let expected = "Work（Codex）已达使用限制，应用已将 检查字幕 切换到 默认。"

    #expect(plain(StandingNoticeText.summary(notice, words)) == expected)
    #expect(plain(StandingNoticeWords.announcement(notice, localizer)) == expected)
  }

  @Test func aCountInAMessageWithNoPluralFormsIsTextInTheLanguagesDigits() {
    #expect(english.isPlural("contentSearch.count"))
    #expect(!english.isPlural("configuration.import.all.skip"))
    // A `{count}` taken as a string: passing the number there would not be a string for its specifier.
    #expect(plain(english.shared("configuration.import.all.skip", named: ["count": "1200"])) == "Leave out (1,200)")
  }

  @Test func aScreenShowingTheSystemsTextApartWordsTheFailureByItsSummary() {
    let error = DaemonError(
      code: "permission_denied", params: ["path": "/srv/a", "detail": "EACCES"], message: "Permission denied")
    #expect(plain(english.message(error)) == "The app is not allowed to read /srv/a: EACCES")
    #expect(plain(english.message(error, summaryFirst: true)) == "The app is not allowed to read /srv/a.")
    #expect(plain(english.summary(error)) == "The app is not allowed to read /srv/a.")
    // With no system text there is nothing apart, so the message stays whole.
    let bare = DaemonError(code: "permission_denied", params: ["path": "/srv/a"], message: "Permission denied")
    #expect(english.summary(bare) == english.message(bare))
  }

  @Test func aCodeWithARemedyLineIsSummarizedAndItsRemedyIsTheLine() throws {
    let error = DaemonError(code: "command_not_found", params: ["agent": "Codex", "command": "/x"], message: "x")
    #expect(plain(english.summary(error)).hasSuffix("so the command was not sent."))
    let notice = StandingNoticeParts(
      try JSONDecoder().decode(
        ControlOutput.StandingNotice.self,
        from: Data(#"{"code": "command_not_found", "params": {"command": "/x"}, "message": "x", "at": 1}"#.utf8)),
      record: { Localizer.daemonCodes[$0] }, has: english.hasShared, sentenceArguments: [])
    #expect(notice.remedy?.key == "daemon.command_not_found.recovery")
  }

  /// The standing notices whose shared words hold a further explanation, by the message each is worded under.
  @Test(arguments: [
    (["agent": "Codex", "agents": "reviewer (opus), kit:security (sonnet)"], "agent_models_unmatched"),
    (["agent": "Claude Code"], "draft_save_unconfirmed"),
    (["agent": "Claude Code", "message": "none"], "draft_save_unconfirmed"),
    (["agent": "Claude Code"], "draft_restore_unconfirmed"),
    (["agent": "Claude Code"], "typing_held"),
  ])
  func aLoneNoticesExplanationIsUnderDetailsItsSummaryOnTheBannerAndBothInTheAnnouncement(
    params: [String: String], message: String
  ) throws {
    let code = String(try #require(message.split(separator: ".").first))
    let notice = ControlOutput.StandingNotice(code: code, params: params, message: "Fallback", at: 1)
    let words = StandingNoticeWords.of(english)
    let failure = StandingNoticeText.failure(notice)
    let summary = StandingNoticeText.summary(notice, words)
    #expect(summary == english.daemonLine(key: "daemon.\(message).summary", failure: failure))

    let parts = StandingNoticeParts(
      notice, record: { Localizer.daemonCodes[$0] }, has: english.hasShared,
      sentenceArguments: english.sharedArgumentNames("daemon.\(code)"))
    #expect(StandingNoticeText.offersList([.notice(notice)], words, parts: { _ in parts }))
    let details = try #require(parts.ownDetails)
    #expect(details.key == "daemon.\(message).details")
    let explanation = english.daemonLine(key: details.key, failure: details.failure)
    #expect(!summary.contains(explanation))

    let announcement = StandingNoticeWords.announcement(notice, english)
    #expect(announcement == english.message(failure))
    #expect(announcement.contains(explanation))
  }

  @Test func theAgentsOnTheirStartersModelAreNamedUnderDetailsAlone() throws {
    let notice = ControlOutput.StandingNotice(
      code: "agent_models_unmatched", params: ["agent": "Codex", "agents": "reviewer (opus)"], message: "Fallback",
      at: 1)
    #expect(
      StandingNoticeText.summary(notice, StandingNoticeWords.of(english))
        == "Some agents run on the model of the agent that starts them.")
    let parts = StandingNoticeParts(
      notice, record: { Localizer.daemonCodes[$0] }, has: english.hasShared, sentenceArguments: [])
    let details = try #require(parts.ownDetails)
    #expect(
      plain(english.daemonLine(key: details.key, failure: details.failure))
        == "Codex has no model matching the one these agents ask for: reviewer (opus).")
  }

  @Test func theGeneratorsRecordsCarryTheRemedyAndSummaryFacts() {
    #expect(Localizer.daemonCodes["agent_models_unmatched"]?.detailsApart == true)
    #expect(Localizer.daemonCodes["launch_enhancements_unavailable"]?.failureAndRemedy == true)
    #expect(Localizer.daemonCodes["handoff_move_failed"]?.failureAndRemedy == false)
    #expect(Localizer.daemonCodes["command_not_found"]?.recoveryLine == true)
    #expect(Localizer.daemonCodes["permission_denied"]?.summaryForDetail == true)
    #expect(Localizer.daemonCodes["account_sharing_failed"]?.summaryForDetail != true)
  }

  @Test func aNestedReasonIsSummarizedWhereTheRemedyIsShownApart() {
    let error = DaemonError(
      code: "launch_enhancements_unavailable",
      params: ["agent": "codex", "reason_code": "config_dir_unreachable", "reason": "gone", "path": "/a"],
      message: "x")
    let remedy = english.shared("daemon.config_dir_unreachable.recovery")
    // The error alert and the arrival's announcement show no remedy apart: the nested failure is worded whole.
    #expect(english.message(error).contains(remedy))
    // The banner's line and its list, which shows the remedy on a line of its own, leave it out of the sentence.
    #expect(!english.summary(error).contains(remedy))
    #expect(plain(english.summary(error)).hasSuffix("is not a directory the daemon can reach."))
  }

  @Test func aNestedShellTimeoutIsItsCommandAndCauseOrItsCauseAloneInASummary() {
    let error = DaemonError(
      code: "launch_enhancements_unavailable",
      params: [
        "agent": "codex", "reason_code": "shell_environment_timeout", "reason": "timed out", "shell": "/bin/zsh",
        "command": "env -0", "timeout": "10s",
      ],
      message: "x")
    let cause = english.shared("daemon.shell_environment_timeout.cause")
    let remedy = english.shared("daemon.shell_environment_timeout.recovery")
    // The sentence says what did not finish and why, not what the timeout's own message says the app will not do.
    let whole = plain(english.message(error))
    #expect(whole.hasSuffix("Reason: /bin/zsh -l -i -c 'env -0' did not finish within 10s. \(cause)"))
    #expect(!whole.contains(remedy))
    // A summary, beside which the command and the remedy are lines of their own, says only why.
    #expect(plain(english.summary(error)).hasSuffix("Reason: \(cause)"))
  }

  @Test func aLineBesideTheSentenceShapesItsValuesAsTheSentenceDoes() throws {
    let agent = try provider
    let held = DaemonError(code: "typing_held", params: ["agent": agent.id], message: "x")
    let details = english.daemonLine(key: "daemon.typing_held.details", failure: held)
    #expect(details.contains(english.isolated(agent.label)))
    let command = english.daemonLine(
      key: "daemon.shell_environment_timeout.command",
      failure: DaemonError(
        code: "shell_environment_timeout", params: ["command": "zsh -l -i -c 'env'", "timeout": "10s"], message: "x"))
    #expect(command.contains(english.isolated("zsh -l -i -c 'env'")))
  }

  @Test func aFailureWhoseOnlyWordsAreTheSystemsIsTheGenericSentenceThoughItsCodeIsWorded() {
    let internalError = DaemonError(code: "internal_error", params: ["detail": "boom"], message: "boom")
    #expect(english.message(internalError) == "Something unexpected went wrong.")
    #expect(english.unwordedText(internalError) == "boom")
    #expect(!english.words(internalError))
    let unexpected = DaemonError(code: "unexpected_error", params: ["detail": "bad reply"], message: "bad reply")
    #expect(english.message(unexpected) == "Something unexpected went wrong.")
  }

  @Test func anUncataloguedFailureWhoseSystemsTextNamesACauseSaysIt() {
    let full = DaemonError(code: "store_io_failed_new", message: "No space left on device (os error 28)")
    #expect(english.message(full) == "The disk is full.")
    let denied = DaemonError(
      code: "internal_error", params: ["detail": "Permission denied (os error 13)"], message: "denied")
    #expect(english.message(denied) == "Access was denied.")
    #expect(english.unwordedText(denied) == "denied")
  }

  @Test func aCodeTheAppRaisesItselfKeepsTheMessageItWasRaisedWith() {
    let own = DaemonError(code: "image_too_large", message: english.shared("terminal.pasteImageTooLarge", "10"))
    #expect(english.message(own) == own.message)
    #expect(english.unwordedText(own) == nil)
  }

  @Test func aNestedFailureTheAppHasNoWordsForIsTheGenericReasonWholeAndInASummary() {
    func nesting(_ reasonCode: String, _ reason: String) -> DaemonError {
      DaemonError(
        code: "launch_enhancements_unavailable",
        params: ["agent": "a", "reason_code": reasonCode, "reason": reason, "detail": reason], message: "x")
    }
    for (error, generic) in [
      (nesting("provider.codex.from_the_future", "Some English text."), "Something unexpected went wrong."),
      (nesting("internal_error", "the English text of it"), "Something unexpected went wrong."),
      (nesting("future_code", "No space left on device (os error 28)"), "The disk is full."),
    ] {
      let raw = error.params["reason"]!
      for text in [english.message(error), english.summary(error)] {
        #expect(plain(text).hasSuffix("Reason: \(generic)"))
        #expect(!text.contains(raw))
      }
      // The daemon's text is said once, on the detail line.
      #expect(english.unwordedText(error) == raw)
      // The alert adds the guidance of the nested failure's classification, as the desktop's does: the guidance to
      // report an unexpected one, the remedy of a full disk.
      let guidance = english.guidance(error, issueURL: "https://example.com")
      #expect(guidance.count == 1)
      #expect(
        english.alertText(error, issueURL: "https://example.com")
          == ([english.message(error)] + guidance + [raw]).joined(separator: "\n\n"))
      #expect(english.words(error))
    }
  }

  @Test func aNestedFailureTheAppWordsLeavesNoDetailLine() {
    let error = DaemonError(
      code: "launch_enhancements_unavailable",
      params: ["agent": "a", "reason": "English reason", "reason_code": "agent_order_invalid"], message: "x")
    #expect(english.unwordedText(error) == nil)
    // The nested failure has no remedy line of its own in the sentence, so the alert adds its remedy.
    #expect(
      english.alertText(error, issueURL: "https://example.com")
        == [
          english.message(error), english.recoveryText("addedAgents", error: error)!,
          english.app("accounts.configureOnHost"),
        ].joined(separator: "\n\n"))
  }

  @Test func aTrustReasonTheAppHasNoWordsForIsSaidGenerically() {
    let error = DaemonError(
      code: "trust_answer_failed",
      params: ["agent": "codex", "reason_code": "future_reason", "reason": "the daemon's English reason"], message: "x")
    let text = english.message(error)
    #expect(text.contains("(something unexpected went wrong)"))
    #expect(!text.contains("the daemon's English reason"))
    #expect(english.unwordedText(error) == "the daemon's English reason")
  }

  @Test func aRequestsFailureIsItsSentenceWithItsEnglishTextApart() {
    let refused = RequestError.daemon(DaemonError(code: "a_future_code", message: "Newer words."))
    #expect(english.failureSentence(refused) == "Something unexpected went wrong.")
    #expect(english.failureDetail(refused) == "Newer words.")
    #expect(english.failureSentence(.connectionLost) == english.shared("connection.error.connectionClosed"))
    #expect(english.failureDetail(RequestError.connectionLost) == nil)
    #expect(english.failureDetail(RequestError.daemon(DaemonError(code: "agent_order_invalid", message: "x"))) == nil)
  }

  @Test func aFailedReadsEnglishTextIsItsDetailOnlyForADaemonFailure() {
    let unworded = BrowseFailure.daemon(DaemonError(code: "a_future_code", message: "Newer words."))
    #expect(english.failureText(unworded) == "Something unexpected went wrong.")
    #expect(english.failureDetail(unworded) == "Newer words.")
    #expect(english.failureDetail(BrowseFailure.daemon(DaemonError(code: "file_not_found", message: "gone"))) == nil)
    #expect(english.failureDetail(BrowseFailure.connectionLost) == nil)
    #expect(english.failureDetail(BrowseFailure.unreadable) == nil)
  }

  @MainActor @Test func theAccountSwitchAlertSaysEachReasonAndEachSessionsRawTextUnderItsName() {
    let failures = [
      AccountSwitching.Failure(
        session: "s1", title: "One", error: .daemon(DaemonError(code: "a_future_code", message: "First words."))),
      AccountSwitching.Failure(
        session: "s2", title: "Two", error: .daemon(DaemonError(code: "session_did_not_stop", message: "x"))),
      AccountSwitching.Failure(
        session: "s3", title: "Three",
        error: .daemon(DaemonError(code: "internal_error", message: "No space left on device (os error 28)"))),
      AccountSwitching.Failure(
        session: "s4", title: "Four", error: .daemon(DaemonError(code: "another_code", message: "First words."))),
      AccountSwitching.Failure(session: "s5", title: "Five", error: .connectionLost),
      AccountSwitching.Failure(
        session: "s6", title: "Six",
        error: .daemon(
          DaemonError(
            code: "permission_denied", params: ["path": "/srv/a", "detail": "EACCES: denied"], message: "x"))),
    ]
    let issueURL = "https://example.com/issues/new"
    let paragraphs = english.accountSwitchFailureText(failures, account: "Work", issueURL: issueURL)
      .components(separatedBy: "\n\n")
    // The count and the account, that they stay on their account, then the sessions, as the desktop's alert orders them.
    #expect(plain(paragraphs[0]).contains("Work"))
    #expect(paragraphs[1] == "They stay on their current account.")
    let lines = paragraphs[2].components(separatedBy: "\n")
    #expect(lines.count == 6)
    // An unexpected failure says so alone; any other says its summary, without the text its details hold.
    #expect(plain(lines[0]).contains("One") && lines[0].contains("Failed unexpectedly."))
    #expect(lines[1].contains(english.shared("dialog.switchAccount.stopReason")))
    #expect(lines[2].contains("The disk is full."))
    #expect(lines[3].contains("Failed unexpectedly."))
    #expect(lines[4].contains(english.shared("connection.error.connectionClosed")))
    #expect(plain(lines[5]).contains("The app is not allowed to read /srv/a."))
    #expect(!lines[5].contains("EACCES"))
    #expect(!paragraphs[2].contains("First words."))
    // Each remedy once, as the desktop's alert says them: stopping the session that did not stop, freeing space, and
    // the access to read.
    let remedies = english.accountSwitchRemedies(failures.compactMap(\.error.daemonError))
    let session = DaemonError(code: "session_did_not_stop", message: "x")
    #expect(
      remedies
        == [
          english.recoveryText("stopProcess", error: session), english.recoveryText("diskSpace", error: session),
          english.recoveryText("readAccess", error: session),
        ].compactMap { $0 })
    #expect(Array(paragraphs[3..<6]) == remedies)
    // The guidance to report, as one of them is unexpected, then each session's raw text under its name.
    #expect(paragraphs[6] == english.reportGuidance(issueURL: issueURL))
    #expect(
      Array(paragraphs[7...]) == [
        "One\nFirst words.", "Three\nNo space left on device (os error 28)", "Four\nFirst words.",
        "Six\nEACCES: denied",
      ])
    // The alert offers Report issue from the failures it says.
    let alert = DialogFailure(title: "t", content: .accountSwitch(failures, account: "Work"))
    #expect(alert.errors.count == 5)
    #expect(english.issueReportURL(alert.errors, info: info(issueURL), device: nil) != nil)
    // With none unexpected, no guidance and no Report issue.
    let expected = DialogFailure(title: "t", content: .accountSwitch([failures[1], failures[2]], account: "Work"))
    #expect(english.issueReportURL(expected.errors, info: info(issueURL), device: nil) == nil)
    let full = english.accountSwitchFailureText([failures[1], failures[2]], account: "Work", issueURL: issueURL)
    #expect(!full.contains(english.reportGuidance(issueURL: issueURL)!))
  }

  @Test func aFailuresRawTextIsTheSystemsDetailOfItsCodeElseTheTextItsWordsLeaveOut() {
    let login = DaemonError(code: "login_failed", params: ["detail": "The CLI said no."], message: "Login failed.")
    #expect(english.detailsText(login) == "The CLI said no.")
    #expect(english.detailsText(DaemonError(code: "login_failed", params: ["detail": " "], message: "x")) == nil)
    #expect(english.detailsText(DaemonError(code: "a_future_code", message: "Newer words.")) == "Newer words.")
    #expect(english.detailsText(DaemonError(code: "file_not_found", message: "gone")) == nil)
  }
}

/// Recovery guidance and links in a dialog’s failure alert.
@MainActor
@Suite struct DialogRemedyTests {
  private let english = Localizer(language: "en")

  @Test func anAccountFailureGivesHostInstructionsAndGitStillOffersALink() {
    let error = DaemonError(code: "agent_not_added", message: "x")
    let notAdded = DialogFailure(title: "t", error: error)
    #expect(english.dialogRemedy(of: notAdded) == nil)
    #expect(english.guidance(error, issueURL: "").contains(english.app("accounts.configureOnHost")))
    // A link out needs no device.
    let git = DialogFailure(
      title: "t", error: DaemonError(code: "binary_not_found", params: ["binary": "git"], message: "x"))
    #expect(english.dialogRemedy(of: git) == .downloadGit)
    // The remedy the dialog names is weighed; Change model has no control here, its dialog staying open under it.
    let unoffered = DialogFailure(
      title: "t",
      error: DaemonError(
        code: "invalid_launch_setting", params: ["field": "model", "value": "x", "agent": "Codex"], message: "no"),
      recovery: "changeModelSetting")
    #expect(english.dialogRemedy(of: unoffered) == nil)
    #expect(english.dialogRemedy(of: DialogFailure(title: "t", message: "words")) == nil)
  }

  @Test func aBatchOffersADownloadLinkWhenAllFailuresShareThatRemedy() {
    let git = RequestError.daemon(DaemonError(code: "binary_not_found", params: ["binary": "git"], message: "x"))
    let first = AccountSwitching.Failure(session: "first", title: "First", error: git)
    let second = AccountSwitching.Failure(session: "second", title: "Second", error: git)
    let lost = AccountSwitching.Failure(session: "third", title: "Third", error: .connectionLost)
    let shared = DialogFailure(title: "Switch account", content: .accountSwitch([first, second], account: "Work"))
    let mixed = DialogFailure(title: "Switch account", content: .accountSwitch([first, lost], account: "Work"))
    #expect(english.dialogRemedy(of: shared) == .downloadGit)
    #expect(english.dialogRemedy(of: mixed) == nil)
  }

  @Test func theSignInHintStandsInForTheAdviceToLogInInABatch() {
    let notSignedIn = DaemonError(code: "account_not_signed_in", params: ["agent_id": "plain"], message: "x")
    let generic = english.accountSwitchRemedies([notSignedIn])
    #expect(generic.first == english.recoveryText("accountNotSignedIn", error: notSignedIn))
    #expect(generic.last == english.app("accounts.configureOnHost"))
    let hinted = english.accountSwitchRemedies([notSignedIn]) { _ in "Run plain login." }
    #expect(hinted == ["Run plain login."])
  }
}
