import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

@MainActor
@Suite struct ConsoleMenuSummaryTests {
  @Test func sidebarNameLeavesEachActionAnIndependentTarget() {
    func nameWidth(_ width: CGFloat, processes: Bool = true, waiting: Bool = false) -> CGFloat {
      SidebarView.consoleNameWidth(
        width: width, inSidebar: true, showsProcesses: processes, othersWaiting: waiting)
    }

    for width: CGFloat in [260, 320, 370, 400] {
      #expect(nameWidth(width, processes: false) - nameWidth(width) == 44)
      #expect(nameWidth(width, waiting: true) < nameWidth(width))
      #expect(nameWidth(width, waiting: true) > 0)
    }
    #expect(nameWidth(320) == 88)
    #expect(nameWidth(320, waiting: true) == 73)
    #expect(nameWidth(180) == 0)
    #expect(nameWidth(370) > nameWidth(320))
  }

  @Test func compactHeaderStillReservesTheProcessButtonInTheToolbar() {
    #expect(
      SidebarView.consoleNameWidth(width: 390, inSidebar: false, showsProcesses: true, othersWaiting: false) == 56)
    #expect(
      SidebarView.consoleNameWidth(width: 390, inSidebar: false, showsProcesses: false, othersWaiting: false) == 100)
  }

  @Test func countsEachUnarchivedSessionUnderItsConsole() throws {
    let summary = try summaries(
      [
        ProtocolFixtures.session(id: "console", console: "one", title: ""),
        ProtocolFixtures.session(
          id: "project", console: "one", project: "p", title: "", status: "waiting_user",
          ["bound_to": "console"]),
        ProtocolFixtures.session(
          id: "project", console: "one", project: "p", title: "", status: "waiting_user",
          ["bound_to": "console"]),
        ProtocolFixtures.session(id: "archive", console: "one", project: "p", title: "", status: "archived"),
        ProtocolFixtures.session(
          id: "other", console: "two", title: "", status: "waiting_user", ["holder_link": "pending"]),
        ProtocolFixtures.session(id: "old", console: "empty", title: "", status: "archived"),
      ])
    let l = Localizer(language: "en")
    #expect(summary["one"]?.accessibilitySummary(l) == l.phrases(["2", l.shared(ShownStatus.waitingUser.labelKey)]))
    #expect(summary["one"]?.badge == .waiting)
    #expect(summary["two"]?.accessibilitySummary(l) == "1")
    #expect(summary["two"]?.badge == .count(1))
    let empty = summary["empty", default: ConsoleMenuSummary()]
    #expect(empty.accessibilitySummary(l) == "0")
    #expect(empty.badge == nil)
  }

  @Test func countStaysWithTheNameEvenWhenWaiting() {
    let l = Localizer(language: "en")
    let summary = ConsoleMenuSummary(count: 2, waiting: true)
    #expect(summary.title("Work", l) == l.isolated("Work") + "\u{00A0}(2)")
  }

  @Test func localizesCountsAndKeepsTheOverflowBadgeInReadingOrder() {
    let l = Localizer(language: "ar")
    #expect(ConsoleMenuSummary().accessibilitySummary(l) == l.number(0))
    #expect(ConsoleMenuSummary(count: 99).accessibilitySummary(l) == l.number(99))
    #expect(ConsoleMenuSummary(count: 100).accessibilitySummary(l) == l.countBadge(100))
    #expect(
      ConsoleMenuSummary(count: 100, waiting: true).accessibilitySummary(l)
        == l.phrases([l.countBadge(100), l.shared(ShownStatus.waitingUser.labelKey)]))
  }

  private func summaries(_ sessions: [ProtocolFixtures.Fields]) throws -> [String: ConsoleMenuSummary] {
    let store = DeviceStore()
    // Apply each record as an upsert, including retransmissions of the same ID.
    for session in sessions {
      let event = Data(ProtocolFixtures.sessionUpserted(session).utf8)
      store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: event))
    }
    return ConsoleMenuSummary.byConsole(store.sessions.values, statuses: store.statuses)
  }
}
