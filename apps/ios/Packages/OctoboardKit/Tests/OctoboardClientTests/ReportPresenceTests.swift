import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func page(_ id: String, session: String, revision: Int? = nil) -> ControlOutput.Page {
  ControlOutput.Page(
    id: id, sessionId: session, content: .init(body: [.unrecognized("x")]), contentRevision: revision,
    submission: nil, submissionRevision: 0, createdAt: 0)
}

private func snapshot(of session: String) throws -> ControlOutput.Event {
  let frame = ProtocolFixtures.snapshot(
    sessions: [ProtocolFixtures.session(id: session, workspace: "w", title: session)])
  return try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
}

/// Which sessions are offered their Report panel ("A project session's Report panel" in
/// `docs/product/right-pane-panels.md`).
@MainActor
@Suite struct ReportPresenceTests {
  @Test func aSessionIsOfferedTheReportOnlyWhileItIsKnownToHavePages() {
    let presence = ReportPresence()
    // Not listed yet: no panel.
    #expect(!presence.offers("s"))
    presence.listed("s", pages: [])
    #expect(!presence.offers("s"))
    presence.listed("s", pages: ["a"])
    #expect(presence.offers("s"))
    presence.apply(.pagesDeleted(.init(sessionId: "s", pages: ["a"])))
    #expect(!presence.offers("s"))
  }

  @Test func aPagePushedToASessionWithNoneIsAnArrivalAndALaterOneIsNot() {
    let presence = ReportPresence()
    presence.apply(.pageCreated(.init(page: page("a", session: "s"))))
    #expect(presence.offers("s"))
    #expect(presence.arrivals["s"] == 1)
    presence.apply(.pageCreated(.init(page: page("b", session: "s"))))
    #expect(presence.arrivals["s"] == 1)
    presence.apply(.pagesDeleted(.init(sessionId: "s", pages: ["a", "b"])))
    presence.apply(.pageCreated(.init(page: page("c", session: "s"))))
    #expect(presence.arrivals["s"] == 2)
    presence.apply(.sessionDeleted(.init(session: "s")))
    #expect(!presence.offers("s"))
    #expect(presence.arrivals["s"] == nil)
  }

  @Test func selectingASessionWhosePagesArrivedOutOfSightIsNotAnArrival() {
    let presence = ReportPresence()
    let first = presence.arrivalCount(of: "s1")
    presence.apply(.pageCreated(.init(page: page("a", session: "s2"))))
    // The page pushed to s2 is no arrival for s1, which stays selected.
    #expect(!presence.arrivalCount(of: "s1").rose(since: first))
    let second = presence.arrivalCount(of: "s2")
    #expect(!second.rose(since: first))
    #expect(!second.rose(since: nil))
    #expect(!presence.arrivalCount(of: "s1").rose(since: second))
  }

  @Test func onlyAPagePushedWhileTheSessionStaysSelectedIsAnArrival() {
    let presence = ReportPresence()
    presence.apply(.pageCreated(.init(page: page("a", session: "s"))))
    let selected = presence.arrivalCount(of: "s")
    presence.listed("s", pages: ["a"])
    #expect(!presence.arrivalCount(of: "s").rose(since: selected))
    presence.apply(.pagesDeleted(.init(sessionId: "s", pages: ["a"])))
    #expect(!presence.arrivalCount(of: "s").rose(since: selected))
    presence.apply(.pageCreated(.init(page: page("b", session: "s"))))
    let arrived = presence.arrivalCount(of: "s")
    #expect(arrived.rose(since: selected))
    presence.apply(.sessionDeleted(.init(session: "s")))
    #expect(!presence.arrivalCount(of: "s").rose(since: arrived))
  }

  @Test func livePagesCountOncePerSessionAndHistoryAddsNothing() {
    let presence = ReportPresence()
    let history = page("history", session: "s1")
    let first = page("a", session: "s1")
    let second = page("b", session: "s1")
    presence.apply(.pageList(.init(id: "list-1", sessionId: "s1", pages: [history])))
    #expect(presence.unseenCount(for: "s1") == 0)

    presence.apply(.pageCreated(.init(page: first)))
    presence.apply(.pageCreated(.init(page: second)))
    presence.apply(.pageCreated(.init(page: first)))
    presence.apply(.pageCreated(.init(page: page("other", session: "s2"))))
    presence.apply(.pageList(.init(id: "list-2", sessionId: "s1", pages: [history, first, second])))
    #expect(presence.unseenCount(for: "s1") == 2)
    #expect(presence.unseenCount(for: "s2") == 1)

    presence.seen(first)
    #expect(presence.unseenCount(for: "s1") == 1)
    #expect(presence.unseenCount(for: "s2") == 1)
  }

  @Test func aRevisionCountsUntilTheCurrentVersionIsShown() {
    let presence = ReportPresence()
    let original = page("a", session: "s")
    let second = page("a", session: "s", revision: 1)
    let third = page("a", session: "s", revision: 2)
    presence.apply(.pageCreated(.init(page: original)))
    presence.seen(original)
    #expect(presence.unseenCount(for: "s") == 0)

    presence.apply(.pageUpdated(.init(page: second)))
    presence.apply(.pageUpdated(.init(page: third)))
    presence.seen(second)
    #expect(presence.unseenCount(for: "s") == 1)
    presence.seen(third)
    presence.apply(.pageUpdated(.init(page: third)))
    presence.apply(.pageUpdated(.init(page: second)))
    #expect(presence.unseenCount(for: "s") == 0)
  }

  @Test func aListingCanLagBehindLivePagesAndWithdrawals() throws {
    let presence = ReportPresence()
    let old = page("old", session: "s")
    let live = page("live", session: "s")
    try presence.apply(snapshot(of: "s"))
    presence.apply(.pageCreated(.init(page: live)))
    presence.apply(.pagesDeleted(.init(sessionId: "s", pages: [old.id])))
    presence.apply(.pageList(.init(id: "list", sessionId: "s", pages: [old])))
    #expect(presence.unseenCount(for: "s") == 1)
    presence.apply(.pagesDeleted(.init(sessionId: "s", pages: [live.id])))
    #expect(!presence.offers("s"))
  }

  @Test func aReconnectKeepsAnUnseenRevisionUntilItIsShown() throws {
    let presence = ReportPresence()
    let original = page("a", session: "s")
    let updated = page("a", session: "s", revision: 1)
    presence.apply(.pageCreated(.init(page: original)))
    presence.seen(original)
    presence.apply(.pageUpdated(.init(page: updated)))

    try presence.apply(snapshot(of: "s"))
    presence.seen(original)
    #expect(presence.unseenCount(for: "s") == 1)
    presence.apply(.pageList(.init(id: "list", sessionId: "s", pages: [updated])))
    presence.seen(updated)
    #expect(presence.unseenCount(for: "s") == 0)
  }

  @Test func withdrawalsAndARefreshedListingClearOnlyThePagesThatHaveGone() throws {
    let presence = ReportPresence()
    let pages = ["a", "b", "c"].map { page($0, session: "s") }
    for page in pages { presence.apply(.pageCreated(.init(page: page))) }
    presence.apply(.pagesDeleted(.init(sessionId: "s", pages: ["a"])))
    #expect(presence.unseenCount(for: "s") == 2)

    try presence.apply(snapshot(of: "s"))
    presence.apply(.pageList(.init(id: "list", sessionId: "s", pages: [pages[2]])))
    #expect(presence.unseenCount(for: "s") == 1)
    presence.seen(pages[2])
    #expect(presence.unseenCount(for: "s") == 0)
  }

  @Test func aFirstPagePushedToTheSelectedSessionIsAnArrival() {
    let presence = ReportPresence()
    presence.listed("s", pages: [])
    let selected = presence.arrivalCount(of: "s")
    presence.apply(.pageCreated(.init(page: page("a", session: "s"))))
    #expect(presence.arrivalCount(of: "s").rose(since: selected))
  }
}

@Suite struct RetryOfferTests {
  @Test func tryAgainIsOfferedOnceStoppedAndWhileARefusalWaits() {
    #expect(ConnectionState.disconnected(.closed).offersRetry)
    #expect(ConnectionState.reconnecting(.link(.authenticationFailed(detail: ""))).offersRetry)
    #expect(ConnectionState.reconnecting(.link(.keyRefused)).offersRetry)
    // A short wait after an outage retries by itself.
    #expect(!ConnectionState.reconnecting(.link(.unreachable(detail: ""))).offersRetry)
    #expect(!ConnectionState.reconnecting(nil).offersRetry)
    #expect(!ConnectionState.connecting.offersRetry)
  }
}
