import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func actionSession(
  _ id: String, project: String? = "p1", status: String = "idle", _ fields: ProtocolFixtures.Fields = [:]
) throws -> ControlOutput.Session {
  try JSONDecoder().decode(
    ControlOutput.Session.self,
    from: Data(F.frame(F.session(id: id, workspace: "c1", project: project, title: id, status: status, fields)).utf8))
}

private func item(
  _ kind: String, state: String, path: String? = nil, branch: String? = "feature"
) throws -> ControlOutput.SessionBranchItem {
  let fields: F.Fields = [
    "kind": kind, "repository": "/repo/.git", "branch": branch.map { $0 as any Sendable } ?? NSNull(),
    "path": path.map { $0 as any Sendable } ?? NSNull(), "uncommitted": state == "uncommitted_changes",
    "tip": kind == "branch" ? "abc123" : NSNull(), "project": "p1", "session": "s1", "state": state,
  ]
  return try JSONDecoder().decode(ControlOutput.SessionBranchItem.self, from: Data(F.frame(fields).utf8))
}

private func tree(
  _ id: String, session: String? = "s1", keepable: Bool = true
) throws -> ControlOutput.ProcessTree {
  let fields: F.Fields = [
    "id": id, "session_id": session.map { $0 as any Sendable } ?? NSNull(), "kept": false, "command": "npm run dev",
    "cwd_missing": false, "started_at": 0, "process_count": 1, "memory_bytes": 1, "ports": [Int](),
    "keepable": keepable,
  ]
  return try JSONDecoder().decode(ControlOutput.ProcessTree.self, from: Data(F.frame(fields).utf8))
}

@Suite struct SessionActionsRequestTests {
  /// The daemon's state/titles.rs and the desktop's sessionLabel.test.ts run this table too.
  @Test func displayTitlesMatchTheDaemon() throws {
    struct Example: Decodable {
      var title: String
      var defaultTitle: String?
      var task: String?
      var expected: String
    }
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("daemon/testdata/session_title_cases.json")
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    for example in try decoder.decode([Example].self, from: Data(contentsOf: file)) {
      var session = try actionSession("s")
      session.title = example.title
      session.defaultTitle = example.defaultTitle
      session.terminalTitle = example.task
      #expect(sessionDisplayTitle(session) == example.expected)
      #expect(session.titleForPrefix("") == (example.defaultTitle ?? example.title))
      #expect(session.titleForPrefix(session.namePrefix) == example.title)
    }
  }

  @Test func pinAndLockSendTheNewValueAndTitleTheirRefusal() throws {
    let s = try actionSession("s1")
    #expect(
      SessionActionRequests.pin(s, true)
        == SessionRequest(
          body: .setSessionPinned(.init(session: "s1", pinned: true)),
          failureTitleKey: "sidebar.session.pinFailedTitle"))
    #expect(SessionActionRequests.pin(s, false).failureTitleKey == "sidebar.session.unpinFailedTitle")
    #expect(SessionActionRequests.lock(s, true).body == .setSessionLocked(.init(session: "s1", locked: true)))
    #expect(SessionActionRequests.lock(s, false).failureTitleKey == "sidebar.session.unlockFailedTitle")
  }

  @Test func resumeIsTitledByWhetherTheSessionWasArchived() throws {
    #expect(
      SessionActionRequests.resume(try actionSession("s1", status: "interrupted")).failureTitleKey
        == "sidebar.session.resumeFailedTitle")
    #expect(
      SessionActionRequests.resume(try actionSession("s1", status: "archived")).failureTitleKey
        == "sidebar.session.reopenFailedTitle")
  }

  @Test func renameNeedsTextBesidesWhiteSpace() throws {
    let s = try actionSession("s1")
    #expect(SessionActionRequests.rename(s, title: "  \n ") == nil)
    #expect(
      SessionActionRequests.rename(s, title: "Review")?.body == .renameSession(.init(session: "s1", title: "Review")))
  }

  @Test func bindAndUnbindNameTheOwner() throws {
    let s = try actionSession("s1")
    let owner = try actionSession("o1", project: nil)
    #expect(SessionActionRequests.bind(s, to: owner).body == .bindSession(.init(session: "s1", owner: "o1")))
    #expect(SessionActionRequests.unbind(s).body == .releaseSession(.init(session: "s1")))
    #expect(SessionActionRequests.unbind(s).failureTitleKey == "dialog.unbindSession.error")
  }

  @Test func deleteUnusedAsksTheDaemonToCheckAtomically() throws {
    let s = try actionSession("s1")
    #expect(
      SessionActionRequests.deleteUnused(s).body == .deleteSession(.init(session: "s1", onlyIfUnused: true)))
  }

  @Test func deletionCarriesTheTrashChoiceAndTheCleanupChoices() throws {
    var cleanup = BranchCleanup(items: [try item("worktree", state: "uncommitted_changes", path: "/wt")])
    cleanup.forceRemove = true
    let request = SessionActionRequests.delete(try actionSession("s1"), trashRecords: true, cleanup: cleanup)
    guard case .deleteSession(let body) = request.body else { Issue.record("not a deletion"); return }
    #expect(body.trashAgentRecords == true)
    #expect(body.forceRemove?.count == 1)
    #expect(body.keep == nil)
  }

  @Test func deletingAnArchiveNamesItsScope() {
    let scope = ArchiveScope(workspace: "c1", project: "p1")
    guard
      case .deleteArchivedSessions(let body) = SessionActionRequests.deleteArchived(scope: scope, trashRecords: false)
        .body
    else { Issue.record("not an archive deletion"); return }
    #expect(body.workspace == "c1")
    #expect(body.hubSession == nil)
    #expect(body.project == "p1")
  }

  @Test func inspectionsAskForProcessesOnlyForAnArchive() {
    #expect(
      SessionActionRequests.inspectBranches(["a"], withProcesses: true)
        == .inspectSessionBranches(.init(sessions: ["a"], processes: true)))
    #expect(
      SessionActionRequests.inspectBranches(["a"], withProcesses: false)
        == .inspectSessionBranches(.init(sessions: ["a"])))
  }
}

@Suite struct SessionActionsRulesTests {
  @Test func aSessionNeverUsedIsDeletedOutrightUnlessAnAgentStartedItOrItIsStarting() throws {
    #expect(SessionRules.isUnused(try actionSession("s"), hasBoundSessions: false))
    #expect(!SessionRules.isUnused(try actionSession("s", ["has_conversation": true]), hasBoundSessions: false))
    #expect(!SessionRules.isUnused(try actionSession("s"), hasBoundSessions: true))
    #expect(!SessionRules.isUnused(try actionSession("s", status: "starting"), hasBoundSessions: false))
    #expect(
      !SessionRules.isUnused(try actionSession("s", ["bound_to": "o", "origin": "session"]), hasBoundSessions: false))
    #expect(
      SessionRules.isUnused(try actionSession("s", ["bound_to": "o", "origin": "user"]), hasBoundSessions: false))
  }

  @Test func aSessionIsUnboundOnlyFromAnOwnerThatIsThereWhileItIsLive() throws {
    let owner = try actionSession("o")
    let bound = try actionSession("s", ["bound_to": "o"])
    let archived = try actionSession("s", status: "archived", ["bound_to": "o"])
    #expect(SessionRules.unbindableOwner(of: "s", in: ["s": bound, "o": owner])?.id == "o")
    #expect(SessionRules.unbindableOwner(of: "s", in: ["s": bound]) == nil)
    #expect(SessionRules.unbindableOwner(of: "s", in: ["o": owner]) == nil)
    #expect(SessionRules.unbindableOwner(of: "s", in: ["s": try actionSession("s"), "o": owner]) == nil)
    #expect(SessionRules.unbindableOwner(of: "s", in: ["s": archived, "o": owner]) == nil)
  }

  @Test func archivingAsksUnlessTheSessionIsAtRestWithNothingUnderIt() throws {
    let idle = try actionSession("s")
    #expect(!SessionRules.archiveNeedsConfirmation([idle], session: idle))
    let working = try actionSession("w", status: "working")
    #expect(SessionRules.archiveNeedsConfirmation([working], session: working))
    let child = try actionSession("c", ["bound_to": "s"])
    #expect(SessionRules.archiveNeedsConfirmation([idle, child], session: idle))
    let archivedChild = try actionSession("c", status: "archived", ["bound_to": "s"])
    #expect(!SessionRules.archiveNeedsConfirmation([idle, archivedChild], session: idle))
    // An unarchived session under an archived child is reached through it.
    let grandchild = try actionSession("g", ["bound_to": "c"])
    #expect(SessionRules.archiveNeedsConfirmation([idle, archivedChild, grandchild], session: idle))
    let background = try actionSession("b", ["background_tasks": [["id": "t", "description": "d"] as F.Fields]])
    #expect(SessionRules.archiveNeedsConfirmation([background], session: background))
    // A standing task ends with the process too.
    let standing = try actionSession(
      "t", ["background_tasks": [["id": "t", "description": "d", "standing": true] as F.Fields]])
    #expect(SessionRules.archiveNeedsConfirmation([standing], session: standing))
  }

  @Test func bindableOwnersAreTheRunningHubSessionsAndCoordinators() throws {
    let target = try actionSession("s")
    let hubSession = try actionSession("cs", project: nil, ["started_at": 5])
    let interrupted = try actionSession("ci", project: nil, status: "interrupted")
    let coordinator = try actionSession("co", ["started_at": 9])
    let worker = try actionSession("w", ["role": "worker"])
    let owners = SessionRules.bindableOwners(
      [target, hubSession, interrupted, coordinator, worker], session: target)
    #expect(owners?.hub.map(\.id) == ["cs"])
    #expect(owners?.project.map(\.id) == ["co"])
    // A project session that has sessions of its own cannot be bound under another coordinator.
    let child = try actionSession("ch", ["bound_to": "s"])
    #expect(SessionRules.bindableOwners([target, coordinator, child], session: target)?.project == [])
    // A hub session, a bound one and an archived one cannot be bound.
    #expect(SessionRules.bindableOwners([hubSession], session: hubSession) == nil)
    #expect(SessionRules.bindableOwners([child], session: child) == nil)
    let archived = try actionSession("a", status: "archived")
    #expect(SessionRules.bindableOwners([archived], session: archived) == nil)
  }

  @Test func deletingAnArchivedOwnerTakesTheArchivedSessionsUnderItsChildrenToo() throws {
    let owner = try actionSession("o", status: "archived")
    let child = try actionSession("c", status: "archived", ["bound_to": "o"])
    let grand = try actionSession("g", status: "archived", ["bound_to": "c"])
    let unrelated = try actionSession("u", status: "archived")
    let live = try actionSession("l", ["bound_to": "o"])
    let ids = SessionRules.boundArchived([owner, child, grand, unrelated, live], owner: "o").map(\.id)
    #expect(Set(ids) == ["c", "g"])
  }

  @Test func aSessionAtItsTurnStopsAHandoffAndBackgroundWorkDoesNot() throws {
    #expect(SessionRules.stopsAHandoff(try actionSession("a", status: "working")))
    #expect(SessionRules.stopsAHandoff(try actionSession("a", status: "dormant")))
    #expect(SessionRules.stopsAHandoff(try actionSession("a", status: "waiting_user")))
    #expect(!SessionRules.stopsAHandoff(try actionSession("a", status: "waiting_user", ["at_usage_limit": true])))
    #expect(!SessionRules.stopsAHandoff(try actionSession("a")))
    let tasks: F.Fields = ["background_tasks": [["id": "t", "type": "shell", "description": "d"] as F.Fields]]
    #expect(!SessionRules.stopsAHandoff(try actionSession("a", tasks)))
    #expect(!SessionRules.stopsAHandoff(try actionSession("a", status: "starting")))
  }
}

@Suite struct SessionActionsCleanupTests {
  @Test func unchosenItemsAreKeptAndChosenOnesForced() throws {
    var cleanup = BranchCleanup(items: [
      try item("worktree", state: "uncommitted_changes", path: "/wt"), try item("branch", state: "unmerged"),
      try item("worktree", state: "locked", path: "/locked"), try item("branch", state: "checked_out"),
    ])
    #expect(cleanup.offered)
    #expect(cleanup.forcible.count == 2)
    #expect(cleanup.locked.count == 1)
    var choices = cleanup.choices
    #expect(choices.forceRemove == nil)
    #expect(choices.keep?.count == 3)

    cleanup.forceRemove = true
    #expect(cleanup.forcing)
    choices = cleanup.choices
    #expect(choices.forceRemove?.count == 2)
    #expect(choices.keep?.count == 1)
    #expect(choices.keep?.first?.state == .locked)
    #expect(choices.forceRemove?.last?.tip == .value("abc123"))
    #expect(choices.forceRemove?.first?.path == .value("/wt"))
  }

  @Test func aChoiceHoldsForTheListItWasMadeOverOnly() throws {
    var cleanup = BranchCleanup(items: [try item("branch", state: "unmerged")])
    cleanup.forceRemove = true
    cleanup.update(items: [
      try item("branch", state: "unmerged"), try item("branch", state: "unmerged", branch: "other"),
    ])
    #expect(!cleanup.forceRemove)
    cleanup.update(items: [])
    #expect(!cleanup.offered)
    #expect(cleanup.choices.keep == nil)
  }

  @Test func processesAreStoppedUnlessKeptAndAHubSessionsAlwaysStop() throws {
    let trees = [
      try tree("1:1"), try tree("2:2"), try tree("3:3", keepable: false), try tree("4:4", session: "workspace"),
    ]
    var stopping = ProcessStopping(trees: trees, isHubSession: { $0 == "workspace" })
    #expect(stopping.keepable.map(\.id) == ["1:1", "2:2"])
    #expect(stopping.unkeepable.map(\.id) == ["3:3"])
    #expect(stopping.always.map(\.id) == ["4:4"])
    #expect(stopping.stoppedCount == 4)
    stopping.setKept(trees[1], true)
    stopping.setKept(trees[2], true)
    stopping.setKept(trees[3], true)
    #expect(stopping.keptIDs == ["2:2"])
    #expect(stopping.stoppedCount == 3)
    let request = SessionActionRequests.archive(try actionSession("s1"), processes: stopping)
    guard case .archiveSession(let body) = request.body else { Issue.record("not an archive"); return }
    #expect(body.keepProcessIds == ["2:2"])
    // A fresh inspection keeps the choice for the trees still listed.
    stopping.update(trees: [trees[0], trees[1]], isHubSession: { _ in false })
    #expect(stopping.keptIDs == ["2:2"])
    stopping.update(trees: [trees[0]], isHubSession: { _ in false })
    #expect(stopping.keptIDs.isEmpty)
  }

  @Test func archivingWithNoChoicesNamesNothing() throws {
    guard case .archiveSession(let body) = SessionActionRequests.archive(try actionSession("s1")).body else {
      Issue.record("not an archive"); return
    }
    #expect(body.forceRemove == nil && body.keep == nil && body.keepProcessIds == nil)
  }

  @Test func anInspectionOffersConfirmationForForcibleItemsLockedWorktreesOrProcesses() throws {
    let plain = ControlOutput.Event.SessionBranchesInspected(items: [try item("branch", state: "removable")])
    #expect(!SessionArchiving.needsConfirmation(plain))
    let unmerged = ControlOutput.Event.SessionBranchesInspected(items: [try item("branch", state: "unmerged")])
    #expect(SessionArchiving.needsConfirmation(unmerged))
    let withProcess = ControlOutput.Event.SessionBranchesInspected(items: [], processes: [try tree("1:1")])
    #expect(SessionArchiving.needsConfirmation(withProcess))
  }
}

@MainActor
@Suite struct SessionArchiveAsksFirstTests {
  @Test func aSessionBeingResumedOrHeldByAnAccountSwitchAsksFirst() async throws {
    let plain = try actionSession("s1")
    let store = DeviceStore()
    let holds = SessionHolds(store: store)
    #expect(!SessionArchiving.asksFirst(sessions: [plain], session: plain, holds: holds))
    // The daemon says a switch holds it.
    let switching = try actionSession("s1", ["switching_account": true])
    #expect(SessionArchiving.asksFirst(sessions: [switching], session: switching, holds: holds))
    // A batch of this app has queued it, which the daemon knows nothing of; until the batch is done with it.
    store.queuedAccountSwitches.insert("s1")
    #expect(SessionArchiving.asksFirst(sessions: [plain], session: plain, holds: holds))
    store.queuedAccountSwitches.remove("s1")
    #expect(!SessionArchiving.asksFirst(sessions: [plain], session: plain, holds: holds))
    // Its resume is asked for and not answered yet.
    let asked = await holds.resuming("s1") {
      SessionArchiving.asksFirst(sessions: [plain], session: plain, holds: holds)
    }
    #expect(asked)
    #expect(!SessionArchiving.asksFirst(sessions: [plain], session: plain, holds: holds))
  }
}

@MainActor
@Suite struct SessionActionsMenuTests {
  private func store(_ sessions: [F.Fields], settings: F.Fields = [:]) -> DeviceStore {
    let store = DeviceStore()
    let snapshot = F.snapshot(
      workspaces: [F.workspace(id: "c1", name: "Work")], projects: [F.project(id: "p1", workspace: "c1", name: "App")],
      sessions: sessions,
      providers: [F.provider(id: "claude", label: "Claude"), F.provider(id: "codex", label: "Codex")],
      settings: settings)
    let event = try! JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8))
    store.apply(event)
    return store
  }

  @Test func aLiveSessionOffersTheFullMenuAndAnArchivedOneOnlyReopenCopyAndDelete() throws {
    let live = F.session(id: "s1", workspace: "c1", project: "p1", title: "A", status: "idle")
    let gone = F.session(id: "s2", workspace: "c1", project: "p1", title: "B", status: "archived")
    let store = store([live, gone])
    let menu = SessionMenuModel(session: store.sessions["s1"]!, store: store)
    #expect(menu.offersPin)
    #expect(menu.changeModel?.isEnabled == true)
    #expect(menu.handoff?.isEnabled == true)
    #expect(menu.removal == .delete)  // never used
    let archived = SessionMenuModel(session: store.sessions["s2"]!, store: store)
    #expect(archived.isArchived)
    #expect(!archived.offersPin && archived.changeModel == nil && archived.handoff == nil && archived.bind == nil)
    #expect(archived.removal == .delete)
  }

  @Test func aLockedSessionCannotBeArchivedOrDeletedAndSaysSo() throws {
    let store = store([
      F.session(
        id: "s1", workspace: "c1", project: "p1", title: "A", status: "working",
        ["locked": true, "has_conversation": true])
    ])
    let menu = SessionMenuModel(session: store.sessions["s1"]!, store: store)
    #expect(menu.removal == .archive)
    #expect(menu.removalItem.disabledReasonKey == "sidebar.session.archiveLocked")
    #expect(menu.handoff?.disabledReasonKey == "accountChoice.handoff.locked")
  }

  @Test func sessionsAtWorkUnderItDoNotHoldHandOff() throws {
    let store = store([
      F.session(id: "s1", workspace: "c1", project: "p1", title: "A", status: "idle"),
      F.session(id: "c", workspace: "c1", project: "p1", title: "Child", status: "working", ["bound_to": "s1"]),
    ])
    #expect(SessionMenuModel(session: store.sessions["s1"]!, store: store).handoff?.isEnabled == true)
  }

  @Test func handoffNeedsAnotherAgentToTakeOver() throws {
    let live = F.session(id: "s1", workspace: "c1", project: "p1", title: "A", status: "idle")
    let only = store([live], settings: ["added_agents": ["claude"]])
    let menu = SessionMenuModel(session: only.sessions["s1"]!, store: only)
    #expect(menu.handoff?.disabledReasonKey == "sidebar.session.handoffNoTarget")
  }

  private func account(_ id: String, agent: String = "claude", disabled: Bool = false) -> F.Fields {
    [
      "id": id, "agent": agent, "name": id, "config_dir": "/home/dev/.\(id)", "share_default_config": false,
      "share_default_config_incomplete": false, "disabled": disabled, "versions": F.Fields(),
    ]
  }

  @Test func switchAccountNeedsAnotherTurnedOnAccountOfTheAgent() throws {
    let live = F.session(id: "s1", workspace: "c1", project: "p1", title: "A", status: "idle")
    func offers(_ accounts: [F.Fields]) -> Bool {
      let store = store([live], settings: ["accounts": accounts])
      return SessionMenuModel(session: store.sessions["s1"]!, store: store).offersSwitchAccount
    }
    // The session on the default account: one more turned-on account of its agent is somewhere to go.
    #expect(offers([account("work")]))
    // A turned-off one, or another agent's, is not.
    #expect(!offers([account("work", disabled: true)]))
    #expect(!offers([account("other", agent: "codex")]))
  }

  @Test func handoffWaitsWithoutAReasonWhileTheSessionsOwnAccountChangesItsSharing() throws {
    let live = F.session(id: "s1", workspace: "c1", project: "p1", title: "A", status: "idle", ["account_id": "work"])
    var fields = try #require(
      JSONSerialization.jsonObject(
        with: Data(
          F.snapshot(
            workspaces: [F.workspace(id: "c1", name: "Work")],
            projects: [F.project(id: "p1", workspace: "c1", name: "App")],
            sessions: [live],
            providers: [F.provider(id: "claude", label: "Claude"), F.provider(id: "codex", label: "Codex")],
            settings: ["accounts": [account("work")]]
          ).utf8)) as? [String: Any])
    fields["account_sharing"] = [
      ["account": "work", "progress": ["share": true, "phase": "changing", "done": 0, "total": 1]]
    ]
    let store = DeviceStore()
    store.apply(
      try JSONDecoder().decode(ControlOutput.Event.self, from: JSONSerialization.data(withJSONObject: fields)))
    let handoff = SessionMenuModel(session: store.sessions["s1"]!, store: store).handoff
    #expect(handoff?.isEnabled == false)
    #expect(handoff?.disabledReasonKey == "")
  }

  @Test func aLastingHoldWinsOverHavingNoOtherAgentAndThatOverOneEndingOnItsOwn() throws {
    let locked = F.session(id: "s1", workspace: "c1", project: "p1", title: "A", status: "idle", ["locked": true])
    let starting = F.session(id: "s2", workspace: "c1", project: "p1", title: "B", status: "starting")
    let only = store([locked, starting], settings: ["added_agents": ["claude"]])
    #expect(
      SessionMenuModel(session: only.sessions["s1"]!, store: only).handoff?.disabledReasonKey
        == "accountChoice.handoff.locked")
    #expect(
      SessionMenuModel(session: only.sessions["s2"]!, store: only).handoff?.disabledReasonKey
        == "sidebar.session.handoffNoTarget")
    let both = store([starting])
    #expect(SessionMenuModel(session: both.sessions["s2"]!, store: both).handoff?.disabledReasonKey == "")
  }

  @Test func aSessionStillStartingHoldsChangeModelBindAndUnbind() throws {
    let store = store([
      F.session(id: "s1", workspace: "c1", project: "p1", title: "A", status: "starting"),
      F.session(id: "o", workspace: "c1", title: "Owner", status: "idle"),
    ])
    let menu = SessionMenuModel(session: store.sessions["s1"]!, store: store)
    #expect(menu.changeModel?.isEnabled == false)
    #expect(menu.bind?.item.isEnabled == false)
    #expect(menu.bind?.owners.hub.map(\.id) == ["o"])
  }

  @Test func aHubSessionOffersNoBinding() {
    let store = store([F.session(id: "cs", workspace: "c1", title: "Workspace")])
    let menu = SessionMenuModel(session: store.sessions["cs"]!, store: store)
    #expect(menu.bind == nil && menu.unbind == nil)
  }

  @Test func queuedAccountSwitchesHoldTheSameMenuActionsAsDaemonSwitches() {
    let store = store([
      F.session(id: "free", workspace: "c1", project: "p1", title: "A", status: "idle"),
      F.session(id: "bound", workspace: "c1", project: "p1", title: "B", status: "idle", ["bound_to": "o"]),
      F.session(id: "o", workspace: "c1", title: "Owner", status: "idle"),
    ])
    store.queuedAccountSwitches = ["free", "bound"]
    let free = SessionMenuModel(session: store.sessions["free"]!, store: store)
    let bound = SessionMenuModel(session: store.sessions["bound"]!, store: store)
    #expect(free.changeModel?.isEnabled == false)
    #expect(free.bind?.item.isEnabled == false)
    #expect(free.handoff?.isEnabled == false)
    #expect(bound.unbind?.isEnabled == false)
  }
}
