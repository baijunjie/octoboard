import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

@MainActor
@Suite struct WorkspaceMenuSummaryTests {
  @Test func workspaceNameUsesTheWidthBesideTwoIndependentActions() {
    func nameWidth(_ width: CGFloat, waiting: Bool = false) -> CGFloat {
      SidebarView.workspaceNameWidth(width: width, othersWaiting: waiting, showsProcesses: false)
    }

    for width: CGFloat in [260, 320, 370, 390, 400] {
      #expect(nameWidth(width, waiting: true) < nameWidth(width))
      #expect(nameWidth(width, waiting: true) > 0)
    }
    #expect(nameWidth(320) == 132)
    #expect(nameWidth(320, waiting: true) == 117)
    #expect(nameWidth(390) == 202)
    #expect(nameWidth(180) == 0)
    #expect(nameWidth(370) > nameWidth(320))
  }

  @Test func workspaceNameReclaimsTheProcessButtonAndItsGapWhenIdle() {
    for waiting in [false, true] {
      let idle = SidebarView.workspaceNameWidth(width: 320, othersWaiting: waiting, showsProcesses: false)
      let active = SidebarView.workspaceNameWidth(width: 320, othersWaiting: waiting, showsProcesses: true)
      #expect(idle - active == 52)
    }
    #expect(SidebarView.workspaceNameWidth(width: 220, othersWaiting: true, showsProcesses: true) == 0)
  }

  @Test func countsEachUnarchivedSessionUnderItsWorkspace() throws {
    let summary = try summaries(
      [
        ProtocolFixtures.session(id: "workspace", workspace: "one", title: ""),
        ProtocolFixtures.session(
          id: "project", workspace: "one", project: "p", title: "", status: "waiting_user",
          ["bound_to": "workspace"]),
        ProtocolFixtures.session(
          id: "project", workspace: "one", project: "p", title: "", status: "waiting_user",
          ["bound_to": "workspace"]),
        ProtocolFixtures.session(id: "archive", workspace: "one", project: "p", title: "", status: "archived"),
        ProtocolFixtures.session(
          id: "other", workspace: "two", title: "", status: "waiting_user", ["holder_link": "pending"]),
        ProtocolFixtures.session(id: "old", workspace: "empty", title: "", status: "archived"),
      ])
    let l = Localizer(language: "en")
    #expect(summary["one"]?.accessibilitySummary(l) == l.phrases(["2", l.shared(ShownStatus.waitingUser.labelKey)]))
    #expect(summary["one"]?.badge == .waiting)
    #expect(summary["two"]?.accessibilitySummary(l) == "1")
    #expect(summary["two"]?.badge == .count(1))
    let empty = summary["empty", default: WorkspaceMenuSummary()]
    #expect(empty.accessibilitySummary(l) == "0")
    #expect(empty.badge == nil)
  }

  @Test func countStaysWithTheNameEvenWhenWaiting() {
    let l = Localizer(language: "en")
    let summary = WorkspaceMenuSummary(count: 2, waiting: true)
    #expect(summary.title("Work", l) == l.isolated("Work") + "\u{00A0}(2)")
  }

  @Test func localizesCountsAndKeepsTheOverflowBadgeInReadingOrder() {
    let l = Localizer(language: "ar")
    #expect(WorkspaceMenuSummary().accessibilitySummary(l) == l.number(0))
    #expect(WorkspaceMenuSummary(count: 99).accessibilitySummary(l) == l.number(99))
    #expect(WorkspaceMenuSummary(count: 100).accessibilitySummary(l) == l.countBadge(100))
    #expect(
      WorkspaceMenuSummary(count: 100, waiting: true).accessibilitySummary(l)
        == l.phrases([l.countBadge(100), l.shared(ShownStatus.waitingUser.labelKey)]))
  }

  private func summaries(_ sessions: [ProtocolFixtures.Fields]) throws -> [String: WorkspaceMenuSummary] {
    let store = DeviceStore()
    // Apply each record as an upsert, including retransmissions of the same ID.
    for session in sessions {
      let event = Data(ProtocolFixtures.sessionUpserted(session).utf8)
      store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: event))
    }
    return WorkspaceMenuSummary.byWorkspace(store.sessions.values, statuses: store.statuses)
  }
}
