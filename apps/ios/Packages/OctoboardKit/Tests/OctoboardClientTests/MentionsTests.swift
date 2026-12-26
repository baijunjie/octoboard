import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private let claude = ControlOutput.SkillMention(prefix: "/", anywhere: false)
private let codex = ControlOutput.SkillMention(prefix: "$", anywhere: true)

private func session(
  _ id: String, workspace: String = "c1", project: String? = "p1", title: String, status: String = "idle",
  startedAt: Int = 0
) throws -> ControlOutput.Session {
  try decoded(
    F.session(id: id, workspace: workspace, project: project, title: title, status: status, startedAt: startedAt))
}

@Suite struct MentionsTests {
  // MARK: - The mention at the caret

  @Test func anAtOpensAtTheStartOrAfterWhitespaceAndRunsToTheEndOfItsWord() {
    #expect(Mentions.mention(in: "@src", caret: 4) == .init(start: 0, end: 4, query: "src"))
    #expect(Mentions.mention(in: "see @sr/x more", caret: 7) == .init(start: 4, end: 9, query: "sr"))
    #expect(Mentions.mention(in: "see @", caret: 5) == .init(start: 4, end: 5, query: ""))
  }

  @Test func anAtInsideAWordAfterWhitespaceInTheQueryOrAfterAChipOpensNone() {
    #expect(Mentions.mention(in: "me@host", caret: 7) == nil)
    #expect(Mentions.mention(in: "@a b", caret: 4) == nil)
    #expect(Mentions.mention(in: "@a@b", caret: 4) == nil)
    #expect(Mentions.mention(in: "\u{FFFC}@a", caret: 3) == nil)
    // A chip ends the word the mention runs to.
    #expect(Mentions.mention(in: "@ab\u{FFFC}", caret: 2) == .init(start: 0, end: 3, query: "a"))
  }

  @Test func claudesSkillPrefixOpensOnlyAsTheFirstCharacterOtherThanWhitespace() {
    #expect(
      Mentions.skillMention(in: "  /rev", caret: 6, skill: claude)
        == .init(start: 2, end: 6, query: "rev", skillPrefix: "/"))
    #expect(Mentions.skillMention(in: "hi /rev", caret: 7, skill: claude) == nil)
  }

  @Test func codexsSkillPrefixOpensAnywhereAfterWhitespace() {
    #expect(
      Mentions.skillMention(in: "run $re now", caret: 7, skill: codex)
        == .init(start: 4, end: 7, query: "re", skillPrefix: "$"))
    #expect(Mentions.skillMention(in: "a$re", caret: 4, skill: codex) == nil)
  }

  @Test func theSkillMentionComesFirstAndAnAgentWithoutOneOpensOnlyTheAtPicker() {
    #expect(Mentions.token(in: "/x", caret: 2, skill: claude)?.skillPrefix == "/")
    #expect(Mentions.token(in: "/x", caret: 2, skill: nil) == nil)
    #expect(Mentions.token(in: "@x", caret: 2, skill: claude) == .init(start: 0, end: 2, query: "x"))
  }

  @Test func aPickIsFollowedByASpaceUnlessWhitespaceFollowsOrItGoesOnIntoADirectory() {
    #expect(Mentions.replacement("X", after: "") == ("X ", 2))
    #expect(Mentions.replacement("X", after: " more") == ("X", 1))
    #expect(Mentions.replacement("@src/", after: "") == ("@src/", 5))
  }

  @Test func aDirectoryWhosePathWouldNotReadBackGoesInAsAChip() {
    #expect(Mentions.directoryMention("src/ui") == "@src/ui/")
    #expect(Mentions.directoryMention("my dir") == nil)
    #expect(Mentions.directoryMention("a@b") == nil)
    #expect(Mentions.directoryMention("100%") == nil)
  }

  // MARK: - What the pickers offer

  @Test func skillsStartingWithTheQueryComeFirstThenThoseContainingItEachInNameOrder() {
    let skills = ["review", "pr-review", "apply", "Reviewer", "zeta"].map { ControlOutput.SessionSkill(name: $0) }
    #expect(Mentions.skills(skills, query: "REV").map(\.name) == ["Reviewer", "review", "pr-review"])
    #expect(Mentions.skills(skills, query: "").map(\.name) == ["Reviewer", "apply", "pr-review", "review", "zeta"])
  }

  @Test func sessionsAreTheSameProjectsThenTheWorkspacesThenOthersTheNewestFirst() throws {
    let current = try session("s0", title: "Me")
    let all = [
      current,
      try session("other", workspace: "c2", project: "p9", title: "Fix other", startedAt: 9),
      try session("workspace", project: nil, title: "Fix workspace", startedAt: 5),
      try session("old", title: "Fix old", startedAt: 1),
      try session("new", title: "Fix new", startedAt: 3),
      try session("gone", title: "Fix gone", status: "archived", startedAt: 4),
      try session("nope", title: "Unrelated", startedAt: 8),
    ]
    let offered = Mentions.sessions(all, current: current, query: "fix", title: \.title)
    #expect(offered.map(\.id) == ["new", "old", "workspace", "other"])
  }

  @Test func aPathMatchesWhereItsCharactersAllFallInOrderAcrossItsDirectories() {
    #expect(Mentions.pathScore("composer/MentionPicker.tsx", query: "cmp/menpk") != nil)
    #expect(Mentions.pathScore("src/a.rs", query: "zz") == nil)
    #expect(Mentions.pathScore("anything", query: "") == 0)
  }

  @Test func theBestMatchesComeFirstThenTheShorterPath() throws {
    let name = try #require(Mentions.pathScore("src/button.ts", query: "but"))
    let buried = try #require(Mentions.pathScore("about/thing.ts", query: "but"))
    #expect(name > buried)
    let paths = Mentions.paths(
      query: "but", listed: [], files: ["about/thing.ts", "src/button.ts", "button.ts"], limit: 30)
    #expect(paths.first == .init(path: "button.ts", directory: false))
    #expect(paths.contains(.init(path: "about", directory: true)))
  }

  @Test func anEmptyQueryOrOneEndingInASlashListsTheDirectoryDirectoriesFirst() {
    let listed = [
      Mentions.PathChoice(path: "src/a.rs", directory: false), .init(path: "src/ui", directory: true),
    ]
    #expect(Mentions.paths(query: "src/", listed: listed, files: ["x"], limit: 30) == listed.reversed())
  }

  @Test func atMostTheLimitAreOfferedEachOnce() {
    let files = (0..<50).map { "dir/file\($0).txt" }
    let offered = Mentions.paths(
      query: "file", listed: [.init(path: "dir/file1.txt", directory: false)], files: files, limit: 30)
    #expect(offered.count == 30)
    #expect(Set(offered.map(\.path)).count == 30)
  }

  @Test func aPathMatchesIgnoringCaseAndOnlyWithAllItsCharactersInOrder() {
    #expect(Mentions.pathScore("composer/MentionPicker.tsx", query: "MENTIONPICKER") != nil)
    #expect(Mentions.pathScore("composer/MentionPicker.tsx", query: "pkm") == nil)
    #expect(Mentions.pathScore("composer/MentionPicker.tsx", query: "x/") == nil)
  }

  @Test func aMatchInTheFileNameScoresAboveOneSpreadOverTheDirectories() throws {
    let name = try #require(Mentions.pathScore("src/button.ts", query: "but"))
    let spread = try #require(Mentions.pathScore("bin/utils/tools.ts", query: "but"))
    #expect(name > spread)
  }

  @Test func aMatchAtASegmentOrWordStartScoresAboveOneInsideAWord() throws {
    let inside = try #require(Mentions.pathScore("src/campaign.tsx", query: "mp"))
    #expect(try #require(Mentions.pathScore("src/MentionPicker.tsx", query: "mp")) > inside)
    #expect(try #require(Mentions.pathScore("src/mention-picker.tsx", query: "mp")) > inside)
    #expect(try #require(Mentions.pathScore("src/mention_picker.tsx", query: "mp")) > inside)
  }

  @Test func aRunOfCharactersScoresAboveTheSameCharactersApart() throws {
    let run = try #require(Mentions.pathScore("lib/apple.ts", query: "app"))
    let apart = try #require(Mentions.pathScore("lib/a-pip.ts", query: "app"))
    #expect(run > apart)
  }

  @Test func theWholePathOfEveryFileAndOfTheDirectoriesAboveItIsMatchedTheBestFirst() {
    let listed = [
      Mentions.PathChoice(path: "README.md", directory: false), .init(path: "src", directory: true),
      .init(path: "docs", directory: true),
    ]
    let files = [
      "packages/ui/src/composer/MentionPicker.tsx", "packages/ui/src/composer/mentions.ts", "docs/campaign.md",
    ]
    #expect(
      Mentions.paths(query: "cmp/menpk", listed: listed, files: files, limit: 10) == [
        .init(path: "packages/ui/src/composer/MentionPicker.tsx", directory: false)
      ])
    #expect(
      Mentions.paths(query: "composer", listed: listed, files: files, limit: 10).first
        == .init(path: "packages/ui/src/composer", directory: true))
    #expect(
      Mentions.paths(query: "s", listed: listed, files: ["src/app/settings.ts"], limit: 10).map(\.path) == [
        "src", "src/app/settings.ts", "src/app", "docs",
      ])
  }

  @Test func aMatchInTheNameComesBeforeOneInTheDirectoriesAboveItAndTheShorterPathBreaksATie() {
    let files = ["lib/app/index.ts", "src/apple.ts", "src/app.ts"]
    #expect(
      Mentions.paths(query: "app", listed: [], files: files, limit: 10).map(\.path) == [
        "lib/app", "src/app.ts", "src/apple.ts", "lib/app/index.ts",
      ])
  }

  @Test func theEntriesOfTheTopDirectoryAreListedDirectoriesFirstForAnEmptyQuery() {
    let listed = [
      Mentions.PathChoice(path: "README.md", directory: false), .init(path: "src", directory: true),
      .init(path: "docs", directory: true),
    ]
    #expect(
      Mentions.paths(query: "", listed: listed, files: ["src/main.ts"], limit: 10).map(\.path) == [
        "src", "docs", "README.md",
      ])
  }

  @Test func aHubSessionHasNoProjectSoItsWorkspaceComesFirst() throws {
    let current = try session("cs", project: nil, title: "Workspace")
    let all = [
      current,
      try session("other", workspace: "c2", project: "p9", title: "Elsewhere", startedAt: 90),
      try session("older", project: nil, title: "Older", startedAt: 10),
      try session("same", project: "p1", title: "Same project", startedAt: 20),
      try session("newer", project: "p2", title: "Newer", startedAt: 30),
    ]
    #expect(
      Mentions.sessions(all, current: current, query: "", title: \.title).map(\.id) == [
        "newer", "same", "older", "other",
      ]
    )
  }

  @Test func aSkillPrefixIsFoundOnAnyLineWhereItMayBeAndNotWithTheCaretBeforeItOrAfterWhitespace() {
    #expect(
      Mentions.skillMention(in: "line\n$a", caret: 7, skill: codex)
        == .init(start: 5, end: 7, query: "a", skillPrefix: "$"))
    #expect(Mentions.skillMention(in: "$done and", caret: 9, skill: codex) == nil)
    #expect(Mentions.skillMention(in: "cost$5", caret: 6, skill: codex) == nil)
    #expect(Mentions.skillMention(in: "/review", caret: 0, skill: claude) == nil)
    #expect(Mentions.skillMention(in: "/ ", caret: 2, skill: claude) == nil)
    #expect(
      Mentions.skillMention(in: "\n\n/rev", caret: 6, skill: claude)
        == .init(start: 2, end: 6, query: "rev", skillPrefix: "/"))
    // The word runs on past the caret.
    #expect(
      Mentions.skillMention(in: "/review more", caret: 3, skill: claude)
        == .init(start: 0, end: 7, query: "re", skillPrefix: "/"))
  }

  @Test func theDirectoryAndNamePartsOfATypedPath() {
    #expect(Mentions.splitPath("src/ui/Bu") == ("src/ui", "Bu"))
    #expect(Mentions.splitPath("Bu") == ("", "Bu"))
    #expect(Mentions.splitPath("src/") == ("src", ""))
  }
}
