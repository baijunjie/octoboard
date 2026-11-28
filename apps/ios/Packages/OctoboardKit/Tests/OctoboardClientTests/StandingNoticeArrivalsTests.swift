import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func notice(_ code: String, at: Int, _ params: [String: String] = [:]) throws -> ControlOutput.StandingNotice {
  try decoded(["code": code, "params": params, "message": "English", "at": at])
}

@MainActor
@Suite struct StandingNoticeArrivalsTests {
  @Test func noticesOnScreenWhenTheViewAppearsAreNotSaidApart() throws {
    let arrivals = StandingNoticeArrivals()
    let first = try notice("hooks_not_received", at: 1)
    arrivals.appeared(session: "s1", shown: [.notice(first)])
    #expect(arrivals.arrival(session: "s1", shown: [.notice(first)], reachable: true) == nil)
  }

  @Test func theFirstArrivalIsSaidOnce() throws {
    let arrivals = StandingNoticeArrivals()
    arrivals.appeared(session: "s1", shown: [])
    let first = try notice("hooks_not_received", at: 1)
    #expect(arrivals.arrival(session: "s1", shown: [.notice(first)], reachable: true)?.notice == first)
    #expect(arrivals.arrival(session: "s1", shown: [.notice(first)], reachable: true) == nil)
  }

  @Test func anArrivalOutOfReachIsHeldThenSaidOnceBack() throws {
    let arrivals = StandingNoticeArrivals()
    arrivals.appeared(session: "s1", shown: [])
    let first = try notice("hooks_not_received", at: 1)
    let second = try notice("conversation_id_unknown", at: 2)
    #expect(arrivals.arrival(session: "s1", shown: [.notice(first)], reachable: false) == nil)
    #expect(arrivals.arrival(session: "s1", shown: [.notice(second), .notice(first)], reachable: false) == nil)
    // Of several held, only the newest is said.
    #expect(
      arrivals.arrival(session: "s1", shown: [.notice(second), .notice(first)], reachable: true)?.notice == second)
    #expect(arrivals.arrival(session: "s1", shown: [.notice(second), .notice(first)], reachable: true) == nil)
  }

  @Test func oneDismissedOrWithdrawnWhileHeldIsNotSaid() throws {
    let arrivals = StandingNoticeArrivals()
    arrivals.appeared(session: "s1", shown: [])
    let first = try notice("hooks_not_received", at: 1)
    #expect(arrivals.arrival(session: "s1", shown: [.notice(first)], reachable: false) == nil)
    #expect(arrivals.arrival(session: "s1", shown: [], reachable: true) == nil)
  }

  @Test func aNoticeRaisedAgainIsANewArrival() throws {
    let arrivals = StandingNoticeArrivals()
    let first = try notice("hooks_not_received", at: 1)
    arrivals.appeared(session: "s1", shown: [.notice(first)])
    let again = try notice("hooks_not_received", at: 9)
    #expect(arrivals.arrival(session: "s1", shown: [.notice(again)], reachable: true)?.notice == again)
  }

  @Test func sessionsAreHeardApart() throws {
    let arrivals = StandingNoticeArrivals()
    let first = try notice("hooks_not_received", at: 1)
    arrivals.appeared(session: "s1", shown: [.notice(first)])
    arrivals.appeared(session: "s2", shown: [])
    #expect(arrivals.arrival(session: "s2", shown: [.notice(first)], reachable: true)?.notice == first)
  }

  private func wait(_ id: String, _ reason: String, place: Int = 0) throws -> BannerItem {
    let message: ControlOutput.HeldMessage = try decoded(
      ProtocolFixtures.heldMessage(id: id, text: id, wait: ProtocolFixtures.boxWait(reason, place: place)))
    return .wait(.held(message), sendsOthers: false)
  }

  @Test func aWaitIsSaidOnceWhateverItsPlaceAndReasonBecome() throws {
    let arrivals = StandingNoticeArrivals()
    arrivals.appeared(session: "s1", shown: [])
    let behind = [try wait("l:1", "behind", place: 1)]
    #expect(arrivals.arrival(session: "s1", shown: behind, reachable: true) == .init(waits: true))
    #expect(arrivals.arrival(session: "s1", shown: [try wait("l:1", "text")], reachable: true) == nil)
  }

  @Test func aWaitAndANoticeThatArriveTogetherAreBothSaid() throws {
    let arrivals = StandingNoticeArrivals()
    arrivals.appeared(session: "s1", shown: [])
    let first = try notice("hooks_not_received", at: 1)
    let shown = [try wait("l:1", "text"), try wait("l:2", "behind", place: 1), .notice(first)]
    #expect(arrivals.arrival(session: "s1", shown: shown, reachable: true) == .init(waits: true, notice: first))
  }
}
