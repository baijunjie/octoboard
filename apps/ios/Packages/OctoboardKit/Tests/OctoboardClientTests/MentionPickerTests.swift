import Foundation
import Observation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private let claude = ControlOutput.SkillMention(prefix: "/", anywhere: false)
private let codex = ControlOutput.SkillMention(prefix: "$", anywhere: true)

/// The debounce's sleep for a test that is not about it: none.
private let noWait: @Sendable (Duration) async -> Void = { _ in }

private func entry(_ name: String, directory: Bool = false) -> ControlOutput.BrowseEntry {
  ControlOutput.BrowseEntry(name: name, kind: directory ? .directory : .file)
}

/// The daemon's side of the picker's reads: the listing of each directory and the project's files, recorded.
@MainActor
@Observable
private final class PickerDaemon {
  var directories: [String: [ControlOutput.BrowseEntry]] = ["": [entry("src", directory: true), entry("README.md")]]
  var files: [String] = ["src/ui/Button.swift", "src/core.swift", "README.md"]
  var complete = true
  var searchFails = false
  var listFails = false
  var skills: Result<[ControlOutput.SessionSkill], RequestError> = .success([.init(name: "review")])
  var browsed: [ControlInput.BrowseBody] = []
  var skillRequests = 0
  /// Held before the skills are answered, so a test can look at the picker while the answer is out.
  @ObservationIgnored var beforeSkills: (() async -> Void)?

  var searches: Int {
    browsed.filter { if case .searchProjectFiles = $0 { true } else { false } }.count
  }

  var browse: MentionPicker.Browse {
    { [self] body, _ in
      browsed.append(body)
      switch body {
      case .listProjectDir(let list):
        if listFails { return .failure(.connectionLost) }
        return .success(
          .projectDir(
            .init(
              project: list.project, path: list.path, rootId: "r", entries: directories[list.path] ?? [], complete: true
            )))
      case .searchProjectFiles(let search):
        if searchFails { return .failure(.daemon(DaemonError(code: "search_failed", params: [:], message: "no"))) }
        let paths = search.query.isEmpty ? files : files.filter { $0.contains(search.query) }
        return .success(
          .projectFileMatches(.init(project: search.project, query: search.query, paths: paths, complete: complete)))
      default:
        return nil
      }
    }
  }

  var request: SessionComposer.Request {
    { [self] body throws(RequestError) in
      guard case .listSessionSkills(let list) = body else { throw .connectionLost }
      skillRequests += 1
      await beforeSkills?()
      switch skills {
      case .success(let skills): return .sessionSkillsListed(.init(session: list.session, skills: skills))
      case .failure(let error): throw error
      }
    }
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct MentionPickerTests {
  private func sync(_ picker: MentionPicker, _ daemon: PickerDaemon, _ text: String, project: String? = "p1") {
    picker.sync(
      text: text, caret: (text as NSString).length, skill: claude, project: project, browse: daemon.browse,
      request: daemon.request)
  }

  @Test func nothingIsAskedBeforeTheDebounceAndATokenTypedMeanwhileReplacesTheFirst() async {
    let daemon = PickerDaemon()
    let time = ManualTime()
    let picker = MentionPicker(session: "s1", sleep: time.sleep)
    sync(picker, daemon, "@s")
    await eventually { time.sleeping == 1 }
    #expect(daemon.browsed.isEmpty)
    #expect(picker.pathPhase == .loading)
    sync(picker, daemon, "@sr")
    #expect(daemon.browsed.isEmpty)
    // The first wait is cancelled, so only the second asks, once it is up.
    await time.fireNext()
    await whenObserved { picker.pathPhase == .loaded }
    #expect(daemon.searches == 1)
    #expect(daemon.browsed.filter { if case .listProjectDir = $0 { true } else { false } }.count == 1)
    #expect(time.sleeping == 0)
  }

  @Test func anEmptyAtListsTheProjectsTopDirectoryDirectoriesFirst() async {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@")
    #expect(picker.isOpen(sending: false))
    #expect(!picker.isOpen(sending: true))
    await whenObserved { picker.pathPhase == .loaded }
    #expect(picker.pathChoices.map(\.path) == ["src", "README.md"])
    // No file search for an empty name.
    #expect(daemon.browsed.count == 1)
  }

  @Test func aNameIsMatchedAcrossTheWholePathOfEveryFileSearchedOnceWhileOpen() async {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@btn")
    await whenObserved { picker.pathPhase == .loaded }
    #expect(picker.pathChoices.first?.path == "src/ui/Button.swift")
    sync(picker, daemon, "@core")
    await whenObserved { picker.pathPhase == .loaded && picker.pathChoices.first?.path == "src/core.swift" }
    let searches = daemon.browsed.filter { if case .searchProjectFiles = $0 { true } else { false } }
    #expect(searches.count == 1)
  }

  @Test func aSearchThatStoppedShortAddsAFileNameSearchAndAFailedOneFails() async {
    let daemon = PickerDaemon()
    daemon.complete = false
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@Button")
    await whenObserved { picker.pathPhase == .loaded }
    let searches = daemon.browsed.compactMap { body -> String? in
      if case .searchProjectFiles(let search) = body { return search.query }
      return nil
    }
    #expect(searches == ["", "Button"])

    let failing = PickerDaemon()
    failing.searchFails = true
    let other = MentionPicker(session: "s1", sleep: noWait)
    sync(other, failing, "@x")
    await whenObserved { other.pathPhase == .failed }
    #expect(other.pathChoices.isEmpty)
  }

  @Test func theOptionsAreSessionsThenFilesAsChipsAndAPathToGoOnIntoADirectory() async throws {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s0", sleep: noWait)
    sync(picker, daemon, "@")
    await whenObserved { picker.pathPhase == .loaded }
    let current =
      try decoded(ProtocolFixtures.session(id: "s0", console: "c1", project: "p1", title: "Me"))
      as ControlOutput.Session
    let other =
      try decoded(ProtocolFixtures.session(id: "s1", console: "c1", project: "p1", title: "Other"))
      as ControlOutput.Session
    let options = picker.options(sessions: [current, other], current: current, title: \.title) { _ in "p1" }
    // Sessions come first, so the first row, which Return picks, is a session where any matches.
    #expect(options.map(\.kind) == [.session, .directory, .file])
    #expect(
      ComposerDraft.pieces(of: options[0].inserted)
        == [.token(.mention(.init(kind: .session, label: "Other", content: "s1")))])
    #expect(options[0].detail == "p1")
    #expect(options[1].inserted == "@src/")
    #expect(
      ComposerDraft.pieces(of: options[2].inserted)
        == [.token(.mention(.init(kind: .file, label: "README.md", content: "README.md")))])
    // At the top directory there is no folder walked into to offer.
    let walked = options.contains(where: \.walked)
    #expect(!walked)
    sync(picker, daemon, "see @")
    let applied = try #require(picker.applying(options[1], to: "see @"))
    #expect(applied.draft == "see @src/")
    #expect(applied.caret == 9)
    // A chip picked after another chip lands after it, the caret after its space, counting each chip as one.
    let earlier = ComposerDraft.marker(.attachment(UUID()))
    sync(picker, daemon, "\u{FFFC} @Oth")
    let session = try #require(
      picker.options(sessions: [current, other], current: current, title: \.title) { _ in nil }.first)
    #expect(session.kind == .session)
    let picked = try #require(picker.applying(session, to: earlier + " @Oth"))
    #expect(picked.draft == earlier + " " + session.inserted + " ")
    #expect(picked.caret == 4)
  }

  @Test func theSkillsAreAskedOncePerOpeningAndAPickWritesThePrefixAndNameAndASpace() async throws {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "/")
    await whenObserved { picker.skillPhase == .loaded }
    sync(picker, daemon, "/re")
    sync(picker, daemon, "/rev")
    #expect(daemon.skillRequests == 1)
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    let options = picker.options(sessions: [current], current: current, title: \.title) { _ in nil }
    #expect(options.map(\.label) == ["/review"])
    #expect(try #require(picker.applying(options[0], to: "/rev")) == ("/review ", 8))
    // Closed and opened again, and after a reconnect, the skills are asked again.
    sync(picker, daemon, "plain")
    sync(picker, daemon, "/")
    await whenObserved { daemon.skillRequests == 2 }
    picker.reconnected(project: "p1", browse: daemon.browse, request: daemon.request)
    await whenObserved { daemon.skillRequests == 3 }
  }

  @Test func anyFailureListingTheSkillsReadsAsCouldNotBeListed() async {
    let daemon = PickerDaemon()
    daemon.skills = .failure(.daemon(DaemonError(code: "session_skills_timed_out", params: [:], message: "slow")))
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "/")
    await whenObserved { picker.skillPhase == .failed }
  }

  @Test func aDismissedPickerStaysClosedUntilAnotherMentionIsBegun() {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@a")
    picker.dismiss()
    #expect(!picker.isOpen(sending: false))
    sync(picker, daemon, "@ab")
    #expect(!picker.isOpen(sending: false))
    sync(picker, daemon, "@ab @")
    #expect(picker.isOpen(sending: false))
  }

  @Test func aConsoleSessionListsNoFiles() {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@", project: nil)
    #expect(daemon.browsed.isEmpty)
  }

  private func sessions(_ count: Int) throws -> [ControlOutput.Session] {
    try (0..<count).map {
      try decoded(ProtocolFixtures.session(id: "o\($0)", console: "c1", project: "p1", title: "Other \($0)"))
    }
  }

  @Test func aDirectoryOrFileWhosePathHoldsWhitespaceGoesInAsAChipWithItsPathQuoted() async throws {
    let daemon = PickerDaemon()
    daemon.directories[""] = [entry("my dir", directory: true), entry("a b.txt"), entry("plain", directory: true)]
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@")
    await whenObserved { picker.pathPhase == .loaded }
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    let options = picker.options(sessions: [], current: current, title: \.title) { _ in nil }
    #expect(options.map(\.kind) == [.directory, .directory, .file])
    #expect(
      ComposerDraft.pieces(of: options[0].inserted)
        == [.token(.mention(.init(kind: .directory, label: "my dir", content: "'my dir'")))])
    #expect(options[1].inserted == "@plain/")
    #expect(
      ComposerDraft.pieces(of: options[2].inserted)
        == [.token(.mention(.init(kind: .file, label: "a b.txt", content: "'a b.txt'")))])
  }

  @Test func aFolderWalkedIntoLeadsTheFilesAsItselfAndPickingItInsertsItsChipAndASpace() async throws {
    let daemon = PickerDaemon()
    daemon.directories["src"] = [entry("ui", directory: true), entry("core.swift")]
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@src/")
    await whenObserved { picker.pathPhase == .loaded }
    #expect(picker.pathDirectory == "src")
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    let options = picker.options(sessions: [], current: current, title: \.title) { _ in nil }
    #expect(options.map(\.label) == ["src/", "src/ui", "src/core.swift"])
    #expect(options.map(\.walked) == [true, false, false])
    #expect(
      ComposerDraft.pieces(of: options[0].inserted)
        == [.token(.mention(.init(kind: .directory, label: "src", content: "src")))])
    // The folders under it still walk further.
    #expect(options[1].inserted == "@src/ui/")
    let applied = try #require(picker.applying(options[0], to: "@src/"))
    #expect(applied.draft == options[0].inserted + " ")
    #expect(applied.caret == 2)
  }

  @Test func aFolderWalkedIntoIsOfferedOnlyOnceListedAndNeverForAPathWithAPercentEscape() async throws {
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    // A folder that cannot be listed, such as one whose name is still being typed, is not offered.
    let failing = PickerDaemon()
    failing.listFails = true
    let unlisted = MentionPicker(session: "s1", sleep: noWait)
    sync(unlisted, failing, "@sr/")
    await whenObserved { unlisted.pathPhase == .loaded }
    #expect(unlisted.pathDirectory == nil)
    #expect(unlisted.options(sessions: [], current: current, title: \.title) { _ in nil }.isEmpty)

    // Nor is one typed with a `%` escape, whose wire form reads otherwise.
    let daemon = PickerDaemon()
    daemon.directories["a%20b"] = [entry("x.txt")]
    let escaped = MentionPicker(session: "s1", sleep: noWait)
    sync(escaped, daemon, "@a%20b/")
    await whenObserved { escaped.pathPhase == .loaded }
    let escapedOffered = escaped.options(sessions: [], current: current, title: \.title) { _ in nil }
      .contains(where: \.walked)
    #expect(!escapedOffered)

    // A name typed after the `/` matches entries instead of offering the folder.
    let named = MentionPicker(session: "s1", sleep: noWait)
    sync(named, daemon, "@src/c")
    await whenObserved { named.pathPhase == .loaded }
    #expect(named.pathDirectory == nil)
    let namedOffered = named.options(sessions: [], current: current, title: \.title) { _ in nil }
      .contains(where: \.walked)
    #expect(!namedOffered)
  }

  @Test func aFolderWalkedIntoCountsTowardTheThirtyFilesListedAndAnEmptyOneOffersOnlyItself() async throws {
    let daemon = PickerDaemon()
    daemon.directories["big"] = (0..<40).map { entry(String(format: "f%02d", $0)) }
    daemon.directories["empty"] = []
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@big/")
    await whenObserved { picker.pathPhase == .loaded }
    let listed = picker.options(sessions: [], current: current, title: \.title) { _ in nil }
    #expect(listed.count == MentionPicker.pathLimit)
    #expect(listed.first?.walked == true)
    #expect(listed.last?.label == "big/f28")

    sync(picker, daemon, "@empty/")
    await whenObserved { picker.pathPhase == .loaded && picker.pathDirectory == "empty" }
    let options = picker.options(sessions: [], current: current, title: \.title) { _ in nil }
    #expect(options.map(\.label) == ["empty/"])
    #expect(options.map(\.walked) == [true])
  }

  @Test func atMostThirtySessionsAreOffered() async throws {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@", project: nil)
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    let offered = picker.options(sessions: try sessions(40), current: current, title: \.title) { _ in nil }
    #expect(offered.count == 30)
    #expect(Set(offered.map(\.id)).count == 30)
  }

  @Test func keystrokesInQuickSuccessAskTheDaemonOnlyForTheLastOne() async {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@s")
    sync(picker, daemon, "@sr")
    sync(picker, daemon, "@src/")
    await whenObserved { picker.pathPhase == .loaded }
    let listed = daemon.browsed.compactMap { body -> String? in
      if case .listProjectDir(let list) = body { return list.path }
      return nil
    }
    #expect(listed == ["src"])
  }

  @Test func aDirectoryThatCannotBeListedListsNothingAndIsNoFailure() async {
    let daemon = PickerDaemon()
    daemon.listFails = true
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@src/Bu")
    await whenObserved { picker.pathPhase != .loading }
    #expect(picker.pathPhase == .loaded)
    #expect(picker.pathChoices.map(\.path) == ["src/ui/Button.swift"])
  }

  @Test func aReconnectAsksAgainForWhatTheOpenPickerShows() async {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@btn")
    await whenObserved { picker.pathPhase == .loaded }
    #expect(daemon.searches == 1)
    picker.reconnected(project: "p1", browse: daemon.browse, request: daemon.request)
    await whenObserved { daemon.searches == 2 && picker.pathPhase == .loaded }
  }

  @Test func theEditorLosingFocusClosesThePicker() async {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "@a")
    #expect(picker.isOpen(sending: false))
    picker.sync(
      text: "@a", caret: nil, skill: claude, project: "p1", browse: daemon.browse, request: daemon.request)
    #expect(!picker.isOpen(sending: false))
  }

  @Test func anAgentWithNoSkillPrefixOpensNoSkillPickerForASlash() {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    picker.sync(
      text: "/", caret: 1, skill: nil, project: "p1", browse: daemon.browse, request: daemon.request)
    #expect(!picker.isOpen(sending: false))
    #expect(daemon.skillRequests == 0)
  }

  @Test func whatTheLastOpeningListedStaysWhileTheSkillsAreAskedAgain() async throws {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "/")
    await whenObserved { picker.skillPhase == .loaded }
    let gate = Gate()
    daemon.beforeSkills = { await gate.wait() }
    sync(picker, daemon, "plain")
    sync(picker, daemon, "/")
    await whenObserved { daemon.skillRequests == 2 }
    #expect(picker.skillPhase == .loading)
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    #expect(
      picker.options(sessions: [], current: current, title: \.title) { _ in nil }.map(\.label) == ["/review"])
    gate.release()
    await whenObserved { picker.skillPhase == .loaded }
  }

  @Test(arguments: [
    RequestError.connectionLost, .daemon(DaemonError(code: "unknown_session", params: [:], message: "gone")),
  ]) func anyFailureListingTheSkillsReadsAsCouldNotBeListedWithNoneOffered(failure: RequestError) async throws {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    sync(picker, daemon, "/")
    await whenObserved { picker.skillPhase == .loaded }
    daemon.skills = .failure(failure)
    sync(picker, daemon, "plain")
    sync(picker, daemon, "/")
    await whenObserved { picker.skillPhase == .failed }
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    #expect(picker.options(sessions: [], current: current, title: \.title) { _ in nil }.isEmpty)
  }

  @Test func aSkillPickedMidTextWithWhitespaceAfterAddsNoSpace() async throws {
    let daemon = PickerDaemon()
    let picker = MentionPicker(session: "s1", sleep: noWait)
    picker.sync(
      text: "run $re now", caret: 7, skill: codex, project: "p1", browse: daemon.browse, request: daemon.request)
    await whenObserved { picker.skillPhase == .loaded }
    let current = try decoded(ProtocolFixtures.session(id: "s1", console: "c1", title: "Me")) as ControlOutput.Session
    let option = try #require(picker.options(sessions: [], current: current, title: \.title) { _ in nil }.first)
    #expect(option.label == "$review")
    #expect(try #require(picker.applying(option, to: "run $re now")) == ("run $review now", 11))
  }
}
