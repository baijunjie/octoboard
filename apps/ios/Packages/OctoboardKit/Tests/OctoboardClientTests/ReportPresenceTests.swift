import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func page(_ id: String, session: String) -> ControlOutput.Page {
  ControlOutput.Page(
    id: id, sessionId: session, content: .init(body: [.unrecognized("x")]), submission: nil, submissionRevision: 0,
    createdAt: 0)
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
