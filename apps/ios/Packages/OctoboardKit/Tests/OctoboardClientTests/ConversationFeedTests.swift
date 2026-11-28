import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

typealias Body = ControlOutput.ConversationBody

func entry(_ seq: Int, _ text: String, turn: Int = 1) -> ControlOutput.ConversationEntry {
  .init(body: .assistant(.init(text: text)), seq: seq, turn: turn)
}

func call(
  _ id: String, status: ControlOutput.ToolStatus = .running, output: String? = nil,
  input: JSONValue = .object([:]), paths: [String] = [], title: String? = nil
) -> Body {
  .toolCall(
    .init(
      callId: id, name: "Tool", category: .command, title: title, input: input, paths: paths, status: status,
      output: output))
}

func pending(_ body: Body, turn: Int = 1) -> ControlOutput.PendingEntry {
  .init(body: body, turn: turn)
}

private func texts(_ feed: ConversationFeed) -> [String] {
  feed.entries.map {
    if case .assistant(let assistant) = $0.body { assistant.text } else { "?" }
  }
}

@Suite struct ConversationFeedTests {
  @Test func aFreshPageIsTakenWhole() {
    var feed = ConversationFeed()
    feed.reset(
      epoch: 3, entries: [entry(4, "e"), entry(3, "d")], hasEarlier: true,
      pending: [pending(.assistant(.init(text: "p")))])
    #expect(feed.epoch == 3)
    #expect(feed.entries.map(\.seq) == [3, 4])
    #expect(feed.hasEarlier)
    #expect(feed.pending.count == 1)
    #expect(feed.earliestSeq == 3)
  }

  @Test func appendedEntriesGoAfterAndARepeatReplacesTheEntryHeld() {
    var feed = ConversationFeed()
    feed.reset(epoch: 1, entries: [entry(0, "a"), entry(1, "b")], hasEarlier: false, pending: [])
    let taken1 = feed.apply(epoch: 1, appended: [entry(1, "B"), entry(2, "c")], updated: nil, pending: nil)
    #expect(taken1)
    #expect(feed.entries.map(\.seq) == [0, 1, 2])
    #expect(texts(feed) == ["a", "B", "c"])
  }

  @Test func anUpdateReplacesAnEntryHeldAndIsDroppedForOneNotHeld() {
    var feed = ConversationFeed()
    feed.reset(
      epoch: 1, entries: [.init(body: call("x"), seq: 5, turn: 1)], hasEarlier: true, pending: [])
    feed.apply(
      epoch: 1, appended: nil,
      updated: [.init(body: call("x", status: .completed, output: "done"), seq: 5, turn: 1), entry(2, "older")],
      pending: nil)
    #expect(feed.entries.map(\.seq) == [5])
    guard case .toolCall(let updated) = feed.entries[0].body else {
      Issue.record("not a tool call")
      return
    }
    #expect(updated.status == .completed)
    #expect(updated.output == "done")
  }

  @Test func pendingEntriesAreReplacedWholeOnlyWhenAnEventCarriesThem() {
    var feed = ConversationFeed()
    feed.reset(epoch: 1, entries: [entry(0, "a")], hasEarlier: false, pending: [])
    feed.apply(epoch: 1, appended: nil, updated: nil, pending: [pending(.assistant(.init(text: "Wor")))])
    feed.apply(epoch: 1, appended: nil, updated: nil, pending: [pending(.assistant(.init(text: "Working on it")))])
    #expect(feed.pending == [pending(.assistant(.init(text: "Working on it")))])
    // An event without `pending` leaves them as they are.
    feed.apply(epoch: 1, appended: [entry(1, "b")], updated: nil, pending: nil)
    #expect(feed.pending.count == 1)
    // The record took it: it lands among the appended entries and the pending ones empty.
    feed.apply(epoch: 1, appended: [entry(2, "Working on it")], updated: nil, pending: [])
    #expect(feed.pending.isEmpty)
    #expect(texts(feed) == ["a", "b", "Working on it"])
  }

  @Test func anEventOfAnotherEpochIsDropped() {
    var feed = ConversationFeed()
    let taken2 = feed.apply(epoch: 1, appended: [entry(0, "a")], updated: nil, pending: nil)
    #expect(!taken2)
    feed.reset(epoch: 2, entries: [entry(0, "a")], hasEarlier: false, pending: [])
    let taken3 = feed.apply(
      epoch: 1, appended: [entry(1, "b")], updated: nil, pending: [pending(.assistant(.init(text: "x")))])
    #expect(!taken3)
    #expect(feed.entries.count == 1)
    #expect(feed.pending.isEmpty)
  }

  @Test func aReplacementDiscardsEverythingHeld() {
    var feed = ConversationFeed()
    feed.reset(
      epoch: 1, entries: (0..<5).map { entry($0, "old \($0)") }, hasEarlier: true,
      pending: [pending(.assistant(.init(text: "p")))])
    feed.reset(epoch: 2, entries: [entry(0, "new")], hasEarlier: false, pending: [])
    #expect(feed.epoch == 2)
    #expect(texts(feed) == ["new"])
    #expect(feed.pending.isEmpty)
    #expect(!feed.hasEarlier)
  }

  @Test func anEarlierPageGoesBeforeAndSaysWhetherMoreAreLeft() {
    var feed = ConversationFeed()
    feed.reset(epoch: 1, entries: [entry(10, "k"), entry(11, "l")], hasEarlier: true, pending: [])
    let taken4 = feed.prepend(epoch: 1, entries: [entry(8, "i"), entry(9, "j")], hasEarlier: true)
    #expect(taken4)
    #expect(feed.entries.map(\.seq) == [8, 9, 10, 11])
    #expect(feed.hasEarlier)
    let taken5 = feed.prepend(epoch: 1, entries: [entry(7, "h")], hasEarlier: false)
    #expect(taken5)
    #expect(!feed.hasEarlier)
    #expect(feed.earliestSeq == 7)
  }

  @Test func aPageOfAnotherEpochIsDroppedAndAnEmptyOneEndsThePaging() {
    var feed = ConversationFeed()
    feed.reset(epoch: 2, entries: [entry(10, "k")], hasEarlier: true, pending: [])
    let taken6 = feed.prepend(epoch: 1, entries: [entry(9, "j")], hasEarlier: true)
    #expect(!taken6)
    #expect(feed.entries.map(\.seq) == [10])
    let taken7 = feed.prepend(epoch: 2, entries: [], hasEarlier: true)
    #expect(taken7)
    #expect(!feed.hasEarlier)
  }

  @Test func entriesOutOfOrderAreHeldInOrderAndNeverTwice() {
    var feed = ConversationFeed()
    feed.reset(epoch: 1, entries: [entry(2, "c"), entry(0, "a")], hasEarlier: false, pending: [])
    feed.apply(epoch: 1, appended: [entry(1, "b"), entry(3, "d"), entry(3, "D")], updated: nil, pending: nil)
    #expect(feed.entries.map(\.seq) == [0, 1, 2, 3])
    #expect(texts(feed) == ["a", "b", "c", "D"])
  }
}

@Suite struct ConversationRowsTests {
  @Test func rowsListKnownKindsThenPendingOnesAndSkipUnknownKinds() {
    var feed = ConversationFeed()
    feed.reset(
      epoch: 1,
      entries: [
        .init(body: .user(.init(text: "hi")), seq: 0, turn: 1),
        .init(body: .unrecognized("future_kind"), seq: 1, turn: 1),
        .init(body: .octoboard(.init(text: "brief")), seq: 2, turn: 2),
        .init(body: call("c1"), seq: 3, turn: 2),
        .init(body: .todos(.init(items: [.init(text: "t", status: "pending")])), seq: 4, turn: 2),
        .init(body: .compaction(.init(summary: nil)), seq: 5, turn: 2),
      ],
      hasEarlier: false, pending: [pending(.assistant(.init(text: "typing"))), pending(call("c2"))])
    let rows = ConversationRows.of(feed)
    #expect(rows.map(\.id) == ["seq:0", "seq:2", "call:c1", "seq:4", "seq:5", "pending:0", "call:c2"])
    #expect(rows.map(\.isPending) == [false, false, false, false, false, true, true])
    #expect(rows[0].content == .user("hi"))
    #expect(rows[1].content == .octoboard("brief"))
  }

  @Test func aToolCallKeepsItsRowFromPendingToRecorded() {
    var feed = ConversationFeed()
    feed.reset(epoch: 1, entries: [], hasEarlier: false, pending: [pending(call("c9"))])
    let before = ConversationRows.of(feed)
    feed.apply(
      epoch: 1, appended: [.init(body: call("c9", status: .completed), seq: 0, turn: 1)], updated: nil, pending: [])
    let after = ConversationRows.of(feed)
    #expect(before.map(\.id) == ["call:c9"])
    #expect(after.map(\.id) == ["call:c9"])
    #expect(!after[0].isPending)
  }

  @Test func aCallIDSeenTwiceFallsBackToTheEntrysPlace() {
    var feed = ConversationFeed()
    feed.reset(
      epoch: 1, entries: [.init(body: call("dup"), seq: 0, turn: 1), .init(body: call("dup"), seq: 1, turn: 1)],
      hasEarlier: false, pending: [])
    #expect(ConversationRows.of(feed).map(\.id) == ["call:dup", "seq:1"])
  }

  @Test func anUnknownToolStatusReadsAsRunning() {
    #expect(ToolCallCard.Status(.unrecognized("waiting_approval")) == .running)
    #expect(ToolCallCard.Status(.declined) == .declined)
    #expect(ToolCallCard.Status(.failed) == .failed)
    #expect(ToolCallCard.Status(.completed) == .completed)
  }

  @Test func theHeadlineIsTheTitlesFirstLineElseTheName() {
    guard case .toolCall(let titled) = call("a", title: "ls -la\nsecond line"),
      case .toolCall(let untitled) = call("b", title: "  ")
    else { return }
    #expect(ToolCallCard(titled).headline == "ls -la")
    #expect(ToolCallCard(untitled).headline == "Tool")
  }
}

@Suite struct ToolCallDetailTests {
  private func toolCall(_ body: Body) -> ControlOutput.ConversationBody.ToolCall {
    guard case .toolCall(let call) = body else { preconditionFailure() }
    return call
  }

  @Test func aPatchInTheInputIsTheChange() {
    let patch = "--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-old\n+new\n"
    let found = ToolCallDetail.patch(of: toolCall(call("p", input: .object(["patch": .string(patch)]))))
    #expect(found == patch)
  }

  @Test func aPatchInTheOutputIsTheChange() {
    let patch = "diff --git a/y b/y\n--- a/y\n+++ b/y\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n"
    #expect(ToolCallDetail.patch(of: toolCall(call("p", status: .completed, output: patch))) == patch)
  }

  @Test func aPairOfOldAndNewStringsIsDiffedUnderTheChangedFile() throws {
    let input: JSONValue = .object([
      "file_path": .string("src/a.swift"), "old_string": .string("one\ntwo\nthree"),
      "new_string": .string("one\n2\nthree"),
    ])
    let text = try #require(ToolCallDetail.patch(of: toolCall(call("e", input: input, paths: ["src/a.swift"]))))
    let parsed = UnifiedPatch(parsing: text)
    #expect(parsed.sections.first?.path == "src/a.swift")
    let lines = parsed.sections.first?.hunks.first?.lines.map { "\($0.kind) \($0.text)" }
    #expect(lines == ["context one", "removed two", "added 2", "context three"])
  }

  @Test func noChangeForAnInputWithoutOne() {
    #expect(ToolCallDetail.patch(of: toolCall(call("c", input: .object(["command": .string("ls")])))) == nil)
    // Two pairs leave it unclear which is the change.
    let two: JSONValue = .object([
      "old_a": .string("1"), "new_a": .string("2"), "old_b": .string("3"), "new_b": .string("4"),
    ])
    #expect(ToolCallDetail.patch(of: toolCall(call("c", input: two))) == nil)
  }

  @Test func theDaemonsChangesAreTheChangeASectionPerFileOverTheInput() throws {
    let input: JSONValue = .object([
      "file_path": .string("ignored.swift"), "old_string": .string("x"), "new_string": .string("y"),
    ])
    var withChanges = toolCall(call("w", input: input, paths: ["new.txt", "/abs/b.rs"]))
    withChanges.changes = [
      .init(path: "new.txt", patch: "@@ -0,0 +1,2 @@\n+one\n+two\n"),
      .init(path: "/abs/b.rs", patch: "@@ -4,1 +4,1 @@ fn main\n-old\n+new", truncated: true),
      .init(path: "past-the-budget.txt", patch: "", truncated: true),
    ]
    let text = try #require(ToolCallDetail.patch(of: withChanges))
    let sections = UnifiedPatch(parsing: text).sections
    #expect(sections.map(\.path) == ["new.txt", "/abs/b.rs", "past-the-budget.txt"])
    #expect(sections[2].hunks.isEmpty)
    #expect(sections[0].hunks.first?.lines.map(\.text) == ["one", "two"])
    #expect(sections[1].hunks.first?.newStart == 4)
    #expect(sections[1].hunks.first?.lines.map { "\($0.kind) \($0.text)" } == ["removed old", "added new"])
    #expect(ToolCallDetail.isPatchTruncated(withChanges))
  }

  @Test func withoutTheDaemonsChangesTheChangeIsReadFromTheInput() throws {
    let input: JSONValue = .object(["old_string": .string("a"), "new_string": .string("b")])
    var empty = toolCall(call("e", input: input, paths: ["f.txt"]))
    empty.changes = []
    let fromEmpty = try #require(ToolCallDetail.patch(of: empty))
    #expect(UnifiedPatch(parsing: fromEmpty).sections.first?.path == "f.txt")
    #expect(!ToolCallDetail.isPatchTruncated(empty))
  }

  @Test func theDaemonsChangesCutToNothingAreShownNotGuessedFromTheInput() throws {
    let input: JSONValue = .object(["old_string": .string("a"), "new_string": .string("b")])
    var cut = toolCall(call("e", input: input, paths: ["f.txt"]))
    cut.changes = [.init(path: "f.txt", patch: "", truncated: true)]
    let text = try #require(ToolCallDetail.patch(of: cut))
    let sections = UnifiedPatch(parsing: text).sections
    #expect(sections.map(\.path) == ["f.txt"])
    #expect(sections[0].hunks.isEmpty)
    #expect(ToolCallDetail.isPatchTruncated(cut))
  }

  @Test func fieldsAreTheInputsKeysInOrderWithLongValuesAsBlocks() {
    let fields = ToolCallDetail.fields(
      of: .object([
        "command": .string("ls"), "timeout": .number(30), "body": .string("a\nb"), "flags": .array([.bool(true)]),
      ]))
    #expect(fields.map(\.key) == ["body", "command", "flags", "timeout"])
    #expect(fields.map(\.isBlock) == [true, false, true, false])
    #expect(fields[3].value == "30")
    #expect(ToolCallDetail.fields(of: .null).isEmpty)
    #expect(ToolCallDetail.fields(of: .string("raw")).map(\.value) == ["raw"])
  }
}
