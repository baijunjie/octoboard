import OctoboardProtocol
import Testing

@testable import OctoboardClient

struct SessionRowActionsTests {
  private typealias Removal = SessionMenuModel.Removal

  @Test func swipeOffersRemovalEvenWhenArchivingNeedsConfirmation() throws {
    let unused = try session("unused")
    let used = try session("used", ["has_conversation": true])
    let locked = try session("locked", ["locked": true])
    let dispatched = try session("dispatched", ["bound_to": "parent", "origin": "session"])
    let starting = try session("starting", status: "starting")
    let working = try session("working", status: "working", ["has_conversation": true])
    let archived = try session("archived", status: "archived")
    let child = try session("child", ["bound_to": used.id])
    let unusedChild = try session("unused-child", ["bound_to": unused.id])

    #expect(Removal.shortcut(session: unused, sessions: [unused]) == .delete)
    #expect(Removal.shortcut(session: used, sessions: [used]) == .archive)
    #expect(Removal.shortcut(session: locked, sessions: [locked]) == nil)
    #expect(Removal.shortcut(session: dispatched, sessions: [dispatched]) == .archive)
    #expect(Removal.shortcut(session: starting, sessions: [starting]) == .archive)
    #expect(Removal.shortcut(session: working, sessions: [working]) == .archive)
    #expect(Removal.shortcut(session: archived, sessions: [archived]) == nil)
    #expect(Removal.shortcut(session: used, sessions: [used, child]) == .archive)
    #expect(Removal.shortcut(session: unused, sessions: [unused, unusedChild]) == .archive)
  }

  @Test func anUnknownStatusOffersNoSwipeAction() throws {
    let unknown = try session("unknown", status: "future-status")
    #expect(Removal.shortcut(session: unknown, sessions: [unknown]) == nil)
  }

  @MainActor
  @Test(arguments: [nil, "p1"] as [String?])
  func unusedAndIdleSessionsAllowFullSwipe(project: String?) throws {
    let unused = try session("unused", project: project)
    let used = try session("used", project: project, ["has_conversation": true])
    let holds = SessionHolds(store: DeviceStore())

    let delete = try #require(Removal.shortcut(session: unused, sessions: [unused]))
    #expect(delete == .delete)
    #expect(delete.allowsFullSwipe(session: unused, sessions: [unused], holds: holds))

    let archive = try #require(Removal.shortcut(session: used, sessions: [used]))
    #expect(archive == .archive)
    #expect(archive.allowsFullSwipe(session: used, sessions: [used], holds: holds))
  }

  @MainActor
  @Test(arguments: ["starting", "working"])
  func activeSessionsRevealArchiveWithoutRunningIt(status: String) throws {
    let active = try session("active", status: status, ["has_conversation": true])
    let holds = SessionHolds(store: DeviceStore())

    let archive = try #require(Removal.shortcut(session: active, sessions: [active]))
    #expect(archive == .archive)
    #expect(!archive.allowsFullSwipe(session: active, sessions: [active], holds: holds))
  }

  @MainActor
  @Test func anIdleSessionWithALiveChildRevealsArchiveWithoutRunningIt() throws {
    let parent = try session("parent", ["has_conversation": true])
    let child = try session("child", status: "working", ["bound_to": parent.id])
    let sessions = [parent, child]
    let holds = SessionHolds(store: DeviceStore())

    let archive = try #require(Removal.shortcut(session: parent, sessions: sessions))
    #expect(archive == .archive)
    #expect(!archive.allowsFullSwipe(session: parent, sessions: sessions, holds: holds))
  }

  @MainActor
  @Test func anInterruptedSessionAllowsFullSwipeUntilItIsResuming() async throws {
    let interrupted = try session("interrupted", status: "interrupted", ["has_conversation": true])
    let sessions = [interrupted]
    let holds = SessionHolds(store: DeviceStore())
    let archive = try #require(Removal.shortcut(session: interrupted, sessions: sessions))
    #expect(archive == .archive)
    #expect(archive.allowsFullSwipe(session: interrupted, sessions: sessions, holds: holds))

    let allowedWhileResuming = await holds.resuming(interrupted.id) {
      archive.allowsFullSwipe(session: interrupted, sessions: sessions, holds: holds)
    }
    #expect(!allowedWhileResuming)
  }

  @MainActor
  @Test(arguments: [false, true])
  func aQueuedMessageDisablesFullSwipeUntilWithdrawn(hasConversation: Bool) throws {
    let target = try session("target", ["has_conversation": hasConversation])
    let store = DeviceStore()
    let holds = SessionHolds(store: store)
    let sessions = [target]
    let action = try #require(Removal.shortcut(session: target, sessions: sessions))
    #expect(action == (hasConversation ? .archive : .delete))

    let queued: ControlOutput.QueuedMessage = try decoded(ProtocolFixtures.queuedMessage(id: "q1", text: "Next step"))
    store.apply(.sessionMessageQueue(.init(session: target.id, messages: [queued])))

    #expect(Removal.shortcut(session: target, sessions: sessions) == action)
    #expect(!action.allowsFullSwipe(session: target, sessions: sessions, holds: holds))
    if hasConversation {
      #expect(SessionArchiving.asksFirst(sessions: sessions, session: target, holds: holds))
    }

    store.apply(.sessionMessageQueue(.init(session: target.id, messages: [])))
    #expect(action.allowsFullSwipe(session: target, sessions: sessions, holds: holds))
  }
}
