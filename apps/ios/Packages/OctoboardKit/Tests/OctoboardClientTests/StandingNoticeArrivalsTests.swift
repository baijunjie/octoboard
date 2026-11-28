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
    arrivals.appeared(session: "s1", shown: [first])
    #expect(arrivals.arrival(session: "s1", shown: [first], reachable: true) == nil)
  }

  @Test func theFirstArrivalIsSaidOnce() throws {
    let arrivals = StandingNoticeArrivals()
    arrivals.appeared(session: "s1", shown: [])
    let first = try notice("hooks_not_received", at: 1)
    #expect(arrivals.arrival(session: "s1", shown: [first], reachable: true) == first)
    #expect(arrivals.arrival(session: "s1", shown: [first], reachable: true) == nil)
  }

  @Test func anArrivalOutOfReachIsHeldThenSaidOnceBack() throws {
    let arrivals = StandingNoticeArrivals()
    arrivals.appeared(session: "s1", shown: [])
    let first = try notice("hooks_not_received", at: 1)
    let second = try notice("conversation_id_unknown", at: 2)
    #expect(arrivals.arrival(session: "s1", shown: [first], reachable: false) == nil)
    #expect(arrivals.arrival(session: "s1", shown: [first, second], reachable: false) == nil)
    // Of several held, only the newest is said.
    #expect(arrivals.arrival(session: "s1", shown: [first, second], reachable: true) == second)
    #expect(arrivals.arrival(session: "s1", shown: [first, second], reachable: true) == nil)
  }

  @Test func oneDismissedOrWithdrawnWhileHeldIsNotSaid() throws {
    let arrivals = StandingNoticeArrivals()
    arrivals.appeared(session: "s1", shown: [])
    let first = try notice("hooks_not_received", at: 1)
    #expect(arrivals.arrival(session: "s1", shown: [first], reachable: false) == nil)
    #expect(arrivals.arrival(session: "s1", shown: [], reachable: true) == nil)
  }

  @Test func aNoticeRaisedAgainIsANewArrival() throws {
    let arrivals = StandingNoticeArrivals()
    let first = try notice("hooks_not_received", at: 1)
    arrivals.appeared(session: "s1", shown: [first])
    let again = try notice("hooks_not_received", at: 9)
    #expect(arrivals.arrival(session: "s1", shown: [again], reachable: true) == again)
  }

  @Test func sessionsAreHeardApart() throws {
    let arrivals = StandingNoticeArrivals()
    let first = try notice("hooks_not_received", at: 1)
    arrivals.appeared(session: "s1", shown: [first])
    arrivals.appeared(session: "s2", shown: [])
    #expect(arrivals.arrival(session: "s2", shown: [first], reachable: true) == first)
  }
}
