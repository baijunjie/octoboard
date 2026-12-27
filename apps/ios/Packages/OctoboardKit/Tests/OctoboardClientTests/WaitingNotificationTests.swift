import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func record(_ fields: F.Fields) throws -> ControlOutput.Session {
  let data = try JSONSerialization.data(withJSONObject: fields)
  return try JSONDecoder().decode(ControlOutput.Session.self, from: data)
}

@MainActor
private final class Recorder: WaitingNotificationSink {
  var notices: [WaitingNotice] = []
  var badges: [Int] = []
  func notify(_ notice: WaitingNotice) { notices.append(notice) }
  func setBadge(_ count: Int) { badges.append(count) }
}

private let workspace = F.workspace(id: "c1", name: "Work")
private let project = F.project(id: "p1", workspace: "c1", name: "api")

@Suite struct WaitingRuleTests {
  @Test func onlyAnEntryIntoTheStateIsNew() {
    #expect(WaitingRule.newlyWaiting(previous: ["a"], current: ["a", "b"]) == ["b"])
    #expect(WaitingRule.newlyWaiting(previous: ["a", "b"], current: ["a"]) == [])
  }

  @Test func withoutABaselineNothingIsNew() {
    #expect(WaitingRule.newlyWaiting(previous: nil, current: ["a"]) == [])
  }

  @Test func aSessionAnsweredAndWaitingAgainIsNewAgain() {
    let answered = WaitingRule.newlyWaiting(previous: ["a"], current: [])
    #expect(answered.isEmpty)
    #expect(WaitingRule.newlyWaiting(previous: [], current: ["a"]) == ["a"])
  }

  @Test func theStoredStatusDecidesWhoWaitsButTheBadgeLeavesOutAnUnreachableOne() throws {
    let sessions = [
      "a": try record(F.session(id: "a", workspace: "c1", title: "A", status: "waiting_user")),
      "b": try record(
        F.session(id: "b", workspace: "c1", title: "B", status: "waiting_user", ["holder_link": "pending"])),
      "c": try record(F.session(id: "c", workspace: "c1", title: "C", status: "dormant")),
    ]
    #expect(WaitingRule.waitingIDs(sessions) == ["a", "b"])
    #expect(WaitingRule.shownCount(sessions) == 1)
  }

  @Test func theLocationNamesTheProjectOrTheWorkspace() throws {
    let workspaces = [
      "c1": try JSONDecoder().decode(
        ControlOutput.Workspace.self, from: JSONSerialization.data(withJSONObject: workspace))
    ]
    let projects = [
      "p1": try JSONDecoder().decode(ControlOutput.Project.self, from: JSONSerialization.data(withJSONObject: project))
    ]
    let inProject = try record(F.session(id: "a", workspace: "c1", project: "p1", title: "Fix"))
    let titledAfterIt = try record(F.session(id: "b", workspace: "c1", project: "p1", title: "api"))
    let hubSession = try record(F.session(id: "c", workspace: "c1", title: "Plan"))
    let orphan = try record(F.session(id: "d", workspace: "c9", title: "Lost"))
    #expect(WaitingRule.location(inProject, workspaces: workspaces, projects: projects) == .name("api"))
    #expect(WaitingRule.location(titledAfterIt, workspaces: workspaces, projects: projects) == nil)
    #expect(
      WaitingRule.location(hubSession, workspaces: workspaces, projects: projects) == .hubSession(workspace: "Work"))
    #expect(WaitingRule.location(orphan, workspaces: workspaces, projects: projects) == .ownHubSession)
    // Where it is, on its own (a toast's title): the project's name even where the session is titled after it.
    #expect(SessionLocation.of(titledAfterIt, workspaces: workspaces, projects: projects) == .name("api"))
    let lost = try record(F.session(id: "e", workspace: "c1", project: "p9", title: "Lost"))
    #expect(SessionLocation.of(lost, workspaces: workspaces, projects: projects) == .unknownProject)
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct WaitingWatcherTests {
  private func device(_ id: String, name: String, sessions: [F.Fields]) -> (DeviceClient, ScriptedLink) {
    let snapshot = F.snapshot(workspaces: [workspace], projects: [project], sessions: sessions)
    let link = ScriptedLink(deviceID: id) { $0.deliver(snapshot) }
    return (DeviceClient(id: id, name: name, link: link, errors: ErrorCenter()), link)
  }

  @Test func replacingAClientResetsItsBadgeAndStartsANewWaitingBaseline() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let waiting = F.session(id: "before", workspace: "c1", title: "Old", status: "waiting_user")
    let baseline = F.session(id: "after", workspace: "c1", title: "New", status: "waiting_user")
    let (old, previous) = device("d1", name: "Before", sessions: [waiting])
    let (new, current) = device("d1", name: "After", sessions: [baseline])
    defer { old.stop(); new.stop() }
    watcher.follow([old])
    old.start()
    await eventually { recorder.badges.last == 1 }
    watcher.follow([new])
    #expect(recorder.badges.last == 0)
    new.start()
    await eventually { recorder.badges.last == 1 }
    #expect(recorder.notices.isEmpty)
    previous.current?.deliver(F.sessionUpserted(baseline))
    current.current?.deliver(F.sessionUpserted(waiting))
    await eventually { recorder.badges.last == 2 }
    #expect(recorder.notices.map(\.deviceName) == ["After"])
  }

  @Test func aSessionAlreadyWaitingAtConnectNotifiesNobody() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let (client, _) = device(
      "d1", name: "Mac", sessions: [F.session(id: "s1", workspace: "c1", title: "A", status: "waiting_user")])
    watcher.follow([client])
    client.start()
    await eventually { client.state == .connected }
    await eventually { recorder.badges.last == 1 }
    #expect(recorder.notices.isEmpty)
    client.stop()
  }

  @Test func aSessionStartingToWaitNotifiesOnceNamingTheDevice() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let (client, link) = device(
      "d1", name: "Mac",
      sessions: [F.session(id: "s1", workspace: "c1", project: "p1", title: "Fix", status: "working")])
    watcher.follow([client])
    client.start()
    await eventually { client.state == .connected }
    let waiting = F.session(id: "s1", workspace: "c1", project: "p1", title: "Fix", status: "waiting_user")
    link.current?.deliver(F.sessionUpserted(waiting))
    link.current?.deliver(F.sessionUpserted(waiting))
    await eventually { recorder.notices.count == 1 }
    let notice = recorder.notices.first
    #expect(notice?.deviceID == "d1")
    #expect(notice?.deviceName == "Mac")
    #expect(notice?.sessionID == "s1")
    #expect(notice?.title == "Fix")
    #expect(notice?.location == .name("api"))
    #expect(recorder.badges.last == 1)

    // Answered, then waiting again: notifies again.
    link.current?.deliver(
      F.sessionUpserted(F.session(id: "s1", workspace: "c1", project: "p1", title: "Fix", status: "working")))
    await eventually { recorder.badges.last == 0 }
    link.current?.deliver(F.sessionUpserted(waiting))
    await eventually { recorder.notices.count == 2 }
    client.stop()
  }

  @Test func theDesktopPreferenceDoesNotAffectWaitingNoticesOrBadge() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let snapshot = F.snapshot(
      workspaces: [workspace], sessions: [F.session(id: "s1", workspace: "c1", title: "A", status: "working")],
      settings: ["notify_session_waiting": false])
    let link = ScriptedLink(deviceID: "d1") { $0.deliver(snapshot) }
    let client = DeviceClient(id: "d1", name: "Mac", link: link, errors: ErrorCenter())
    watcher.follow([client])
    client.start()
    await eventually { client.state == .connected }
    link.current?.deliver(F.sessionUpserted(F.session(id: "s1", workspace: "c1", title: "A", status: "waiting_user")))
    await eventually { recorder.badges.last == 1 }
    #expect(recorder.notices.map(\.sessionID) == ["s1"])
    client.stop()
  }

  @Test func aReconnectDoesNotNotifyAWaitAlreadyNotified() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let (client, link) = device("d1", name: "Mac", sessions: [F.session(id: "s1", workspace: "c1", title: "A")])
    watcher.follow([client])
    client.start()
    await eventually { client.state == .connected }
    link.setOnOpen {
      $0.deliver(
        F.snapshot(
          workspaces: [workspace, F.workspace(id: "c9", name: "After")],
          sessions: [F.session(id: "s1", workspace: "c1", title: "A", status: "waiting_user")]))
    }
    link.current?.deliver(F.sessionUpserted(F.session(id: "s1", workspace: "c1", title: "A", status: "waiting_user")))
    await eventually { recorder.notices.count == 1 }
    link.dropCurrent()
    // The second snapshot is the one with the workspace the first lacked; the watcher took it when the store did.
    await eventually { client.store.workspaces["c9"] != nil }
    #expect(recorder.notices.count == 1)
    client.stop()
  }

  @Test func theBadgeCountsEveryDeviceAndForgetsOneRemoved() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let (one, _) = device(
      "d1", name: "Mac", sessions: [F.session(id: "s1", workspace: "c1", title: "A", status: "waiting_user")])
    let (two, _) = device(
      "d2", name: "Server", sessions: [F.session(id: "s2", workspace: "c1", title: "B", status: "waiting_user")])
    watcher.follow([one, two])
    one.start()
    two.start()
    await eventually { recorder.badges.last == 2 }
    watcher.follow([one])
    #expect(recorder.badges.last == 1)
    one.stop()
    two.stop()
  }
}
