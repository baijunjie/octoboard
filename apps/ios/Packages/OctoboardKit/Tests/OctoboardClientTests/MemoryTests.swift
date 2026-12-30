import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func event(_ fields: F.Fields) throws -> ControlOutput.Event {
  try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.frame(fields).utf8))
}

private let workspaceScope: F.Fields = ["kind": "workspace", "workspace_id": "c-1"]

private func entryFields(
  _ id: String, version: Int = 1, updatedAt: Int = 1, summary: String = "S", scope: F.Fields = workspaceScope,
  writer: F.Fields = ["kind": "user"]
) -> F.Fields {
  [
    "scope": scope, "id": id, "summary": summary, "content": "C\(version)", "local": false, "created_at": 0,
    "updated_at": updatedAt, "updated_by": writer, "version": version,
  ]
}

private func entry(_ id: String, version: Int = 1, updatedAt: Int = 1) throws -> ControlOutput.MemoryEntry {
  guard
    case .memorySaved(let saved) = try event([
      "type": "memory_saved", "entry": entryFields(id, version: version, updatedAt: updatedAt),
    ])
  else { throw CancellationError() }
  return saved.entry
}

private func line(_ id: String, version: Int = 1, updatedAt: Int = 1) throws -> ControlOutput.MemoryIndexEntry {
  HeldMemory.line(try entry(id, version: version, updatedAt: updatedAt))
}

struct HeldMemoryTests {
  @Test func theIndexDecodesAndKeepsTheCreatingSessionAcrossAnEdit() throws {
    let creator = "original-session"
    var sourceLine = indexLine("a", version: 1)
    sourceLine["creator_session_id"] = creator
    guard
      case .memoryList(let listed) = try event([
        "type": "memory_list", "scope": workspaceScope,
        "memories": [sourceLine, indexLine("legacy", version: 1)],
      ])
    else { throw CancellationError() }
    let held = HeldMemory(index: listed.memories)
    #expect(held.index.first { $0.id == "a" }?.creatorSessionId == creator)
    let legacy = try #require(held.index.first { $0.id == "legacy" })
    #expect(legacy.creatorSessionId == nil)
    #expect(held.contents.isEmpty)
    #expect(try entry("legacy").creatorSessionId == nil)

    var fields = entryFields("a", version: 2)
    fields["creator_session_id"] = creator
    guard case .memorySaved(let saved) = try event(["type": "memory_saved", "entry": fields]) else {
      throw CancellationError()
    }
    let memory = held.saving(saved.entry)
    #expect(memory.index.first { $0.id == "a" }?.creatorSessionId == creator)
    #expect(memory.index.first { $0.id == "a" }?.version == 2)
    #expect(memory.contents["a"]?.creatorSessionId == creator)
  }

  @Test func aSaveKeepsTheIndexMostRecentFirst() throws {
    var memory = HeldMemory()
    memory = memory.saving(try entry("a", updatedAt: 1)).saving(try entry("b", updatedAt: 3))
    memory = memory.saving(try entry("a", version: 2, updatedAt: 5))
    #expect(memory.index.map(\.id) == ["a", "b"])
    #expect(memory.contents["a"]?.version == 2)
    #expect(memory.deleting(["a"]).index.map(\.id) == ["b"])
    #expect(memory.deleting(["a"]).contents["a"] == nil)
  }

  @Test func aReadNeverStepsBackOrBringsBackADeletedEntry() throws {
    let memory = HeldMemory(index: [try line("a", version: 2)])
    #expect(memory.reading(try entry("a", version: 1)).contents["a"] == nil)
    #expect(memory.reading(try entry("a", version: 2)).contents["a"]?.version == 2)
    #expect(memory.reading(try entry("a", version: 3)).index.first?.version == 3)
    #expect(memory.reading(try entry("gone")) == memory)
  }

  @Test func aListingTakesTheChangesBroadcastWhileItWasOut() throws {
    let held = HeldMemory(index: [try line("a")], contents: ["a": try entry("a"), "x": try entry("x")])
    let during: [MemoryChange] = [
      .saved(try entry("b", version: 1, updatedAt: 9)), .saved(try entry("a", version: 1)), .deleted(["c"]),
    ]
    let next = held.listing([try line("a", version: 2), try line("c")], during: during)
    #expect(next.index.map(\.id) == ["b", "a"])
    #expect(next.index.first { $0.id == "a" }?.version == 2)
    #expect(next.contents["x"] == nil)
    #expect(next.staleContents == ["a"])
  }

  @Test func aChangeIsTheTargetsOnlyWhenItsScopeIsTheTargets() throws {
    let workspace = MemoryTarget.workspace("c-1")
    let place = MemoryTarget.project("p-1", hostID: "local", path: "/w")
    let saved = try event(["type": "memory_saved", "entry": entryFields("a")])
    #expect(MemoryChange(saved, for: workspace) != nil)
    #expect(MemoryChange(saved, for: place) == nil)
    let deleted = try event([
      "type": "memories_deleted", "scope": ["kind": "place", "host_id": "local", "path": "/w"] as F.Fields,
      "memories": ["a"],
    ])
    #expect(MemoryChange(deleted, for: place) == .deleted(["a"]))
    #expect(MemoryChange(deleted, for: .project("p-2", hostID: "local", path: "/other")) == nil)
    let unknown = try event(["type": "memories_deleted", "scope": ["kind": "galaxy"] as F.Fields, "memories": ["a"]])
    #expect(MemoryChange(unknown, for: workspace) == nil)
  }
}

struct MemoryTargetTests {
  @Test func requestsNameTheMemoryAndOnlyAWorkspaceMarksEntriesLocal() throws {
    let workspace = MemoryTarget.workspace("c-1")
    #expect(workspace.list == .listMemories(.init(workspace: "c-1")))
    #expect(
      workspace.save(summary: "s", content: "c", local: true, editing: ("m", 4))
        == .saveMemory(.init(workspace: "c-1", memory: "m", summary: "s", content: "c", local: true, version: 4)))
    let place = MemoryTarget.project("p-1", hostID: "h", path: "/w")
    #expect(!place.flagsLocal)
    #expect(
      place.save(summary: "s", content: "c", local: true)
        == .saveMemory(.init(project: "p-1", summary: "s", content: "c")))
    #expect(place.deleteAll == .deleteMemories(.init(project: "p-1")))
  }
}

struct MemoryRulesTests {
  @Test func aSummaryIsOneLineOfOneToTwoHundredCharacters() {
    #expect(MemoryRules.isValidSummary("  Fine "))
    #expect(!MemoryRules.isValidSummary("   "))
    #expect(!MemoryRules.isValidSummary("two\nlines"))
    #expect(MemoryRules.isValidSummary(String(repeating: "é", count: 200)))
    #expect(!MemoryRules.isValidSummary(String(repeating: "a", count: 201)))
  }

  @Test func theLimitsAreTheDaemons() {
    #expect(MemoryRules.maxEntries == 200)
    #expect(MemoryRules.maxSummaryCharacters == 200)
    #expect(MemoryRules.maxContentBytes == 16_384)
  }

  @Test func aSummaryWithAnyControlCharacterIsRefused() {
    #expect(!MemoryRules.isValidSummary("a\tb"))
    #expect(!MemoryRules.isValidSummary("a\u{7}b"))
    #expect(MemoryRules.isValidSummary("\n  padded  \n"))
  }

  @Test func contentIsCountedInBytesOfUtf8() {
    #expect(MemoryRules.contentBytes("é") == 2)
    #expect(!MemoryRules.hasContent(" \n"))
  }

  @Test func theWriterIsTheUserAnAgentOrNone() throws {
    #expect(MemoryRules.Writer(.user) == .user)
    #expect(MemoryRules.Writer(.agent(.init(agent: "codex"))) == .agent("codex"))
    #expect(MemoryRules.Writer(.unrecognized("robot")) == .unknown)
  }
}

@MainActor
struct MemoryModelTests {
  @Test func eventsOfTheTargetAreAppliedAndOthersIgnored() async throws {
    let link = ScriptedLink(deviceID: "d")
    let client = DeviceClient(id: "d", name: "D", link: link, errors: ErrorCenter())
    let model = MemoryModel(target: .workspace("c-1"))
    model.take(try event(["type": "memory_saved", "entry": entryFields("a")]), client: client)
    model.take(
      try event([
        "type": "memory_saved", "entry": entryFields("b", scope: ["kind": "workspace", "workspace_id": "c-2"]),
      ]),
      client: client)
    #expect(model.memory.index.map(\.id) == ["a"])
    model.take(try event(["type": "memories_deleted", "scope": workspaceScope, "memories": ["a"]]), client: client)
    #expect(model.memory.index.isEmpty)
  }

  @Test func theOrphanedListFollowsBroadcastsOnly() async throws {
    let link = ScriptedLink(deviceID: "d")
    let client = DeviceClient(id: "d", name: "D", link: link, errors: ErrorCenter())
    let model = OrphanedMemoryModel()
    let place: F.Fields = ["host_id": "h", "path": "/w", "entries": 2, "updated_at": 1]
    model.take(try event(["type": "orphaned_memory_list", "id": "r1", "places": [place]]), client: client)
    #expect(model.places.isEmpty)
    model.take(try event(["type": "orphaned_memory_list", "places": [place]]), client: client)
    #expect(model.places.map(\.path) == ["/w"] && model.status == .ready)
  }
}

struct MemorySettingsTests {
  private func provider(_ id: String, memory: String) throws -> ControlOutput.ProviderInfo {
    var fields = F.provider(id: id, label: id)
    fields["native_memory"] = memory
    let frame = F.snapshot(providers: [fields])
    guard case .snapshot(let snapshot) = try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
    else { throw CancellationError() }
    return snapshot.providers[0]
  }

  @Test func theAgentsOwnMemoryIsNamedByWhetherALaunchTurnsItOff() throws {
    let providers = [
      try provider("claude", memory: "switchable"), try provider("codex", memory: "unswitchable"),
      try provider("grok", memory: "absent"), try provider("pi", memory: "switchable"),
    ]
    let all = NativeMemory.agents(providers: providers, added: nil)
    #expect(all.turnedOff == ["claude", "pi"] && all.kept == ["codex"])
    let added = NativeMemory.agents(providers: providers, added: ["pi", "grok"])
    #expect(added.turnedOff == ["pi"] && added.kept.isEmpty)
  }

  @Test func theNewSwitchesAreSearchableInTheirSections() {
    let context = SettingsSearchContext(settings: nil, keepAwake: false, updatesItself: false)
    let behavior = SettingsSearch.index(.agentBehavior).filter { $0.shown(context) }.map(\.id)
    #expect(behavior.contains("auto_approve_scheduled_task_changes"))
    #expect(
      behavior.firstIndex(of: "auto_approve_extension_changes")
        == behavior.firstIndex(of: "auto_approve_branch_claims").map { $0 + 1 })
    let memory = SettingsSearch.index(.memory).filter { $0.shown(context) }.map(\.id)
    #expect(memory == ["memory_enabled", "memory.leftBehind"])
    #expect(DaemonSwitch.memoryEnabled.descriptionOn == "settings.memory.enabled.sharedDescription.on")
    #expect(DaemonSwitch.autoApproveScheduledTaskChanges.label == "settings.autoApproveScheduledTaskChanges.label")
    #expect(DaemonSwitch.autoApproveExtensionChanges.label == "settings.autoApproveExtensionChanges.label")
    #expect(
      DaemonSwitch.autoApproveExtensionChanges.descriptionOn == "settings.autoApproveExtensionChanges.description.on")
  }
}

@MainActor
struct ProjectRemovalMemoryTests {
  @Test func thePlacesMemoryGoesOnlyWhenAsked() throws {
    var plan = ProjectRemovalPlan(project: "p-1", running: [])
    guard case .deleteProject(let kept) = plan.request() else { Issue.record("not a removal"); return }
    #expect(kept.deleteMemory == nil)
    plan.deleteMemory = true
    guard case .deleteProject(let deleted) = plan.request() else { Issue.record("not a removal"); return }
    #expect(deleted.deleteMemory == true)
  }

  @Test func anotherProjectAtThePlaceSharesIt() throws {
    let store = DeviceStore()
    _ = store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(projects: [
            F.project(id: "p-1", workspace: "c-1", name: "web"),
            F.project(id: "p-2", workspace: "c-2", name: "web"),
            F.project(id: "p-3", workspace: "c-1", name: "api"),
          ]).utf8)))
    #expect(ProjectRemovalPlan.sharesPlace(store.projects["p-1"]!, among: store.projects))
    #expect(!ProjectRemovalPlan.sharesPlace(store.projects["p-3"]!, among: store.projects))
  }

  @Test func aPlaceIsAHostAndAPathTogether() throws {
    let store = DeviceStore()
    _ = store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(projects: [
            F.project(id: "p-1", workspace: "c-1", name: "web"),
            F.project(id: "p-2", workspace: "c-1", name: "web", ["host_id": "other"]),
            F.project(id: "p-3", workspace: "c-1", name: "web", ["path": "/home/dev/web2"]),
          ]).utf8)))
    // The same path on another host, or another path on the same host, is another place.
    #expect(!ProjectRemovalPlan.sharesPlace(store.projects["p-1"]!, among: store.projects))
    // A project alone is not sharing with itself.
    #expect(!ProjectRemovalPlan.sharesPlace(store.projects["p-1"]!, among: ["p-1": store.projects["p-1"]!]))
  }
}

private func indexLine(_ id: String, version: Int, updatedAt: Int = 1) -> F.Fields {
  [
    "id": id, "summary": "S", "local": false, "created_at": 0, "updated_at": updatedAt,
    "updated_by": ["kind": "user"] as F.Fields, "version": version,
  ]
}

private func listReply(_ id: String, _ lines: [F.Fields]) -> String {
  F.frame(["type": "memory_list", "id": id, "scope": workspaceScope, "memories": lines])
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct MemoryModelRequestTests {
  private let workspaceTarget = MemoryTarget.workspace("c-1")

  /// A client connected to a daemon that answers as `answer` says.
  private func connected(
    _ answer: @escaping @Sendable (ControlInput.Request, ScriptedConnection) -> Void
  ) async -> (client: DeviceClient, link: ScriptedLink) {
    let snapshot = F.snapshot()
    let link = ScriptedLink(deviceID: "d") { connection in
      connection.deliver(snapshot)
      connection.setOnSend(answer)
    }
    let client = DeviceClient(
      id: "d", name: "D", link: link, errors: ErrorCenter(),
      heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    return (client, link)
  }

  private func reads(_ link: ScriptedLink) -> Int {
    (link.current?.sent ?? []).filter { if case .readMemory = $0.body { true } else { false } }.count
  }

  private func listings(_ link: ScriptedLink) -> Int {
    (link.current?.sent ?? []).filter { if case .listMemories = $0.body { true } else { false } }.count
  }

  @Test func theIndexIsAskedForAndContentHeldOfAChangedEntryIsReadAgain() async throws {
    let (client, link) = await connected { request, connection in
      guard let id = request.id else { return }
      switch request.body {
      case .listMemories: connection.deliver(listReply(id, [indexLine("a", version: 2)]))
      case .readMemory:
        connection.deliver(F.frame(["type": "memory_content", "id": id, "entry": entryFields("a", version: 2)]))
      default: break
      }
    }
    let model = MemoryModel(target: workspaceTarget)
    model.take(try event(["type": "memory_saved", "entry": entryFields("a", version: 1)]), client: client)
    #expect(model.status == .loading)
    await model.list(client)
    #expect(model.status == .ready)
    #expect(model.memory.index.map(\.version) == [2])
    // The content held was of version 1 and was read again.
    #expect(model.memory.contents["a"]?.version == 2)
    #expect(reads(link) == 1)
    client.stop()
  }

  @Test func anEntryHeldAtTheIndexVersionIsNotReadAgainUnlessAskedTo() async throws {
    let (client, link) = await connected { request, connection in
      guard let id = request.id else { return }
      switch request.body {
      case .listMemories: connection.deliver(listReply(id, [indexLine("a", version: 1)]))
      case .readMemory:
        connection.deliver(F.frame(["type": "memory_content", "id": id, "entry": entryFields("a", version: 1)]))
      default: break
      }
    }
    let model = MemoryModel(target: workspaceTarget)
    await model.list(client)
    let first = try await model.read("a", client: client)
    #expect(first?.version == 1)
    let held = try await model.read("a", client: client)
    #expect(held == first)
    #expect(reads(link) == 1)
    _ = try await model.read("a", client: client, fresh: true)
    #expect(reads(link) == 2)
    client.stop()
  }

  @Test func aFailedFirstListingFailsAndALaterOneRecovers() async throws {
    let refuse = ManagedFlag()
    let (client, _) = await connected { request, connection in
      guard let id = request.id, case .listMemories = request.body else { return }
      if refuse.isOn {
        connection.deliver(F.error(id: id, code: "store_write_failed", message: "no"))
      } else {
        connection.deliver(listReply(id, [indexLine("a", version: 1)]))
      }
    }
    refuse.set(true)
    let model = MemoryModel(target: workspaceTarget)
    await model.list(client)
    #expect(model.status == .failed)
    #expect(model.failure?.code == "store_write_failed")
    refuse.set(false)
    await model.list(client)
    #expect(model.status == .ready)
    #expect(model.failure == nil)
    // Once there is an index, a failing listing leaves it and the screen on it.
    refuse.set(true)
    await model.list(client)
    #expect(model.status == .ready)
    #expect(model.memory.index.map(\.id) == ["a"])
    #expect(model.failure?.code == "store_write_failed")
    client.stop()
  }

  @Test func aSnapshotAsksForTheIndexAgain() async throws {
    let (client, link) = await connected { request, connection in
      guard let id = request.id, case .listMemories = request.body else { return }
      connection.deliver(listReply(id, []))
    }
    let model = MemoryModel(target: workspaceTarget)
    model.take(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.snapshot().utf8)), client: client)
    await eventually { listings(link) == 1 }
    await eventually { model.status == .ready }
    client.stop()
  }

  @Test func aChangeBroadcastWhileTheListingIsOutIsPutOverIt() async throws {
    let (client, _) = await connected { request, connection in
      guard let id = request.id, case .listMemories = request.body else { return }
      connection.deliver(F.frame(["type": "memory_saved", "entry": entryFields("b", updatedAt: 9)]))
      connection.deliver(listReply(id, [indexLine("a", version: 1)]))
    }
    let model = MemoryModel(target: workspaceTarget)
    let following = Task { await model.follow(client) }
    await eventually { model.status == .ready }
    #expect(model.memory.index.map(\.id) == ["b", "a"])
    following.cancel()
    client.stop()
  }
}

/// A switch a scripted daemon reads from its own thread.
private final class ManagedFlag: @unchecked Sendable {
  private let lock = NSLock()
  private var on = false
  var isOn: Bool { lock.withLock { on } }
  func set(_ value: Bool) { lock.withLock { on = value } }
}

struct MemoryEditTests {
  private func entry(_ summary: String, _ content: String, local: Bool = false, version: Int) throws
    -> ControlOutput.MemoryEntry
  {
    var fields = entryFields("a", version: version, summary: summary)
    fields["content"] = content
    fields["local"] = local
    guard case .memorySaved(let saved) = try event(["type": "memory_saved", "entry": fields]) else {
      throw CancellationError()
    }
    return saved.entry
  }

  @Test func aChangeElsewhereResetsOnlyTheFieldsItChangedAndNamesTheUsersEditsItReplaced() throws {
    var edit = MemoryEdit(entry: try entry("Sum", "Body", version: 1))
    edit.values.summary = "My summary"
    edit.values.content = "My body"
    let replaced = edit.follow(try entry("Sum", "Their body", version: 2))
    #expect(replaced == [.content])
    #expect(edit.values.summary == "My summary" && edit.values.content == "Their body")
    #expect(edit.version == 2)
    #expect(edit.edited)
  }

  @Test func aFieldTheUserLeftAloneFollowsWithoutBeingNamed() throws {
    var edit = MemoryEdit(entry: try entry("Sum", "Body", version: 1))
    edit.values.content = "Mine"
    #expect(edit.follow(try entry("New sum", "Body", local: true, version: 2)).isEmpty)
    #expect(edit.values.summary == "New sum" && edit.values.local && edit.values.content == "Mine")
  }

  @Test func theVersionAlreadyReadAndANewEntryChangeNothing() throws {
    var edit = MemoryEdit(entry: try entry("Sum", "Body", version: 3))
    edit.values.summary = "Mine"
    #expect(edit.follow(try entry("Other", "Other", version: 3)).isEmpty)
    #expect(edit.values.summary == "Mine")
    var new = MemoryEdit(entry: nil)
    #expect(new.follow(try entry("Other", "Other", version: 1)).isEmpty)
    #expect(new.version == nil && !new.edited)
  }

  @Test func anOlderVersionThanTheOneReadChangesNothing() throws {
    var edit = MemoryEdit(entry: try entry("Sum", "Body", version: 3))
    #expect(edit.follow(try entry("Old", "Old", version: 2)).isEmpty)
    #expect(edit.values.summary == "Sum" && edit.version == 3)
  }

  @Test func anEditTheOtherSideMatchedIsNotNamedAsReplaced() throws {
    var edit = MemoryEdit(entry: try entry("Sum", "Body", version: 1))
    edit.values.summary = "Same"
    edit.values.content = "Mine"
    // The other side wrote the user's summary and another content: only the content was replaced.
    #expect(edit.follow(try entry("Same", "Theirs", version: 2)) == [.content])
    #expect(edit.values.summary == "Same" && !edit.edited)
  }
}

struct ListWordingTests {
  @Test func partsAreJoinedAsTheLanguageJoinsThem() {
    #expect(ListWording.joined(["A", "B", "C"], locale: Locale(identifier: "en_US")) == "A, B, and C")
    #expect(ListWording.joined(["A"], locale: Locale(identifier: "en_US")) == "A")
  }
}
