import Foundation
import OctoboardProtocol
import Synchronization
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private let conversationID = "123e4567-e89b-12d3-a456-426614174000"

/// A `conversation_located` reply naming `location`.
private func located(_ location: F.Fields) throws -> ControlOutput.Event {
  try JSONDecoder().decode(
    ControlOutput.Event.self,
    from: Data(F.frame(["type": "conversation_located", "id": "r", "location": location]).utf8))
}

private func session(_ id: String) throws -> ControlOutput.Session {
  try decoded(F.session(id: id, workspace: "c1", project: "p1", title: id))
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ResumeLookupTests {
  @Test func theDaemonIsAskedOnlyOnceTheIdHasRested() async throws {
    let time = ManualTime()
    let lookup = ResumeLookup(sleep: { await time.sleep($0) })
    let asked = Mutex(0)
    let reply = try located(["kind": "not_found"])
    let task = Task {
      await lookup.locate(asking: true, project: "p1", id: conversationID, sessions: { [:] }) {
        _ throws(RequestError) in
        asked.withLock { $0 += 1 }
        return reply
      }
    }
    await eventually { time.sleeping == 1 }
    #expect(lookup.state == .pending)
    #expect(asked.withLock { $0 } == 0)
    await time.fireNext()
    await task.value
    #expect(lookup.state == .found(.notFound))
    #expect(asked.withLock { $0 } == 1)
  }

  @Test func aLookupReplacedWhileItRestsAsksNothing() async {
    let time = ManualTime()
    let lookup = ResumeLookup(sleep: { await time.sleep($0) })
    let asked = Mutex(0)
    let task = Task {
      await lookup.locate(asking: true, project: "p1", id: conversationID, sessions: { [:] }) {
        _ throws(RequestError) in
        asked.withLock { $0 += 1 }
        throw .connectionLost
      }
    }
    await eventually { time.sleeping == 1 }
    task.cancel()
    await task.value
    #expect(asked.withLock { $0 } == 0)
  }

  @Test func anIdThatIsNoneOrATabNotAskingLeavesItIdle() async {
    let lookup = ResumeLookup(sleep: { _ in Issue.record("slept") })
    await lookup.locate(asking: true, project: "p1", id: "nope", sessions: { [:] }) { _ throws(RequestError) in
      throw .connectionLost
    }
    #expect(lookup.state == .idle)
    await lookup.locate(asking: false, project: "p1", id: conversationID, sessions: { [:] }) {
      _ throws(RequestError) in throw .connectionLost
    }
    #expect(lookup.state == .idle)
  }

  @Test func aSessionTheStoreDoesNotHoldYetIsAskedAboutOnceMore() async throws {
    let lookup = ResumeLookup(sleep: { _ in })
    let reply = try located(["kind": "archived_session", "session": "s9"])
    let before = lookup.key(asking: true, project: "p1", id: conversationID)
    await lookup.locate(asking: true, project: "p1", id: conversationID, sessions: { [:] }) {
      _ throws(RequestError) in reply
    }
    let after = lookup.key(asking: true, project: "p1", id: conversationID)
    #expect(after != before)
    // The same answer again does not ask a third time.
    await lookup.locate(asking: true, project: "p1", id: conversationID, sessions: { [:] }) {
      _ throws(RequestError) in reply
    }
    #expect(lookup.key(asking: true, project: "p1", id: conversationID) == after)
  }

  @Test func aSessionTheStoreHoldsIsNotAskedAboutAgain() async throws {
    let lookup = ResumeLookup(sleep: { _ in })
    let reply = try located(["kind": "live_session", "session": "s1"])
    let held = ["s1": try session("s1")]
    let before = lookup.key(asking: true, project: "p1", id: conversationID)
    await lookup.locate(asking: true, project: "p1", id: conversationID, sessions: { held }) {
      _ throws(RequestError) in reply
    }
    #expect(lookup.key(asking: true, project: "p1", id: conversationID) == before)
    #expect(lookup.state == .found(.liveSession(.init(session: "s1"))))
  }

  @Test func aRefusalSayingTheAnswerIsStaleAsksAgainAndNotFoundDoesNot() {
    let lookup = ResumeLookup(sleep: { _ in })
    let before = lookup.key(asking: true, project: "p1", id: conversationID)
    lookup.refused("conversation_to_resume_not_found")
    lookup.refused("account_disabled")
    #expect(lookup.key(asking: true, project: "p1", id: conversationID) == before)
    lookup.refused("conversation_in_session")
    #expect(lookup.key(asking: true, project: "p1", id: conversationID) != before)
  }

  @Test func aFailedAskIsHeld() async {
    let lookup = ResumeLookup(sleep: { _ in })
    await lookup.locate(asking: true, project: "p1", id: conversationID, sessions: { [:] }) {
      _ throws(RequestError) in throw .connectionLost
    }
    #expect(lookup.state == .failed(.connectionLost))
  }
}
