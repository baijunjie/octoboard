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

private let console = F.console(id: "c1", name: "Work")
private let project = F.project(id: "p1", console: "c1", name: "api")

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
      "a": try record(F.session(id: "a", console: "c1", title: "A", status: "waiting_user")),
      "b": try record(
        F.session(id: "b", console: "c1", title: "B", status: "waiting_user", ["holder_link": "pending"])),
      "c": try record(F.session(id: "c", console: "c1", title: "C", status: "dormant")),
    ]
    #expect(WaitingRule.waitingIDs(sessions) == ["a", "b"])
    #expect(WaitingRule.shownCount(sessions) == 1)
  }

  @Test func theLocationNamesTheProjectOrTheConsole() throws {
    let consoles = [
      "c1": try JSONDecoder().decode(ControlOutput.Console.self, from: JSONSerialization.data(withJSONObject: console))
    ]
    let projects = [
      "p1": try JSONDecoder().decode(ControlOutput.Project.self, from: JSONSerialization.data(withJSONObject: project))
    ]
    let inProject = try record(F.session(id: "a", console: "c1", project: "p1", title: "Fix"))
    let titledAfterIt = try record(F.session(id: "b", console: "c1", project: "p1", title: "api"))
    let consoleSession = try record(F.session(id: "c", console: "c1", title: "Plan"))
    let orphan = try record(F.session(id: "d", console: "c9", title: "Lost"))
    #expect(WaitingRule.location(inProject, consoles: consoles, projects: projects) == .name("api"))
    #expect(WaitingRule.location(titledAfterIt, consoles: consoles, projects: projects) == nil)
    #expect(
      WaitingRule.location(consoleSession, consoles: consoles, projects: projects) == .consoleSession(console: "Work"))
    #expect(WaitingRule.location(orphan, consoles: consoles, projects: projects) == .ownConsoleSession)
    // Where it is, on its own (a toast's title): the project's name even where the session is titled after it.
    #expect(SessionLocation.of(titledAfterIt, consoles: consoles, projects: projects) == .name("api"))
    let lost = try record(F.session(id: "e", console: "c1", project: "p9", title: "Lost"))
    #expect(SessionLocation.of(lost, consoles: consoles, projects: projects) == .unknownProject)
  }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct WaitingWatcherTests {
  private func device(_ id: String, name: String, sessions: [F.Fields]) -> (DeviceClient, ScriptedLink) {
    let snapshot = F.snapshot(consoles: [console], projects: [project], sessions: sessions)
    let link = ScriptedLink(deviceID: id) { $0.deliver(snapshot) }
    return (DeviceClient(id: id, name: name, link: link, errors: ErrorCenter()), link)
  }

  @Test func aSessionAlreadyWaitingAtConnectNotifiesNobody() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let (client, _) = device(
      "d1", name: "Mac", sessions: [F.session(id: "s1", console: "c1", title: "A", status: "waiting_user")])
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
      "d1", name: "Mac", sessions: [F.session(id: "s1", console: "c1", project: "p1", title: "Fix", status: "working")])
    watcher.follow([client])
    client.start()
    await eventually { client.state == .connected }
    let waiting = F.session(id: "s1", console: "c1", project: "p1", title: "Fix", status: "waiting_user")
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
      F.sessionUpserted(F.session(id: "s1", console: "c1", project: "p1", title: "Fix", status: "working")))
    await eventually { recorder.badges.last == 0 }
    link.current?.deliver(F.sessionUpserted(waiting))
    await eventually { recorder.notices.count == 2 }
    client.stop()
  }

  @Test func theDaemonsSwitchOffLeavesOutTheNoticeButKeepsTheBadge() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let snapshot = F.snapshot(
      consoles: [console], sessions: [F.session(id: "s1", console: "c1", title: "A", status: "working")],
      settings: ["notify_session_waiting": false])
    let link = ScriptedLink(deviceID: "d1") { $0.deliver(snapshot) }
    let client = DeviceClient(id: "d1", name: "Mac", link: link, errors: ErrorCenter())
    watcher.follow([client])
    client.start()
    await eventually { client.state == .connected }
    link.current?.deliver(F.sessionUpserted(F.session(id: "s1", console: "c1", title: "A", status: "waiting_user")))
    await eventually { recorder.badges.last == 1 }
    #expect(recorder.notices.isEmpty)
    client.stop()
  }

  @Test func aReconnectDoesNotNotifyAWaitAlreadyNotified() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let (client, link) = device("d1", name: "Mac", sessions: [F.session(id: "s1", console: "c1", title: "A")])
    watcher.follow([client])
    client.start()
    await eventually { client.state == .connected }
    link.setOnOpen {
      $0.deliver(
        F.snapshot(
          consoles: [console, F.console(id: "c9", name: "After")],
          sessions: [F.session(id: "s1", console: "c1", title: "A", status: "waiting_user")]))
    }
    link.current?.deliver(F.sessionUpserted(F.session(id: "s1", console: "c1", title: "A", status: "waiting_user")))
    await eventually { recorder.notices.count == 1 }
    link.dropCurrent()
    // The second snapshot is the one with the console the first lacked; the watcher took it when the store did.
    await eventually { client.store.consoles["c9"] != nil }
    #expect(recorder.notices.count == 1)
    client.stop()
  }

  @Test func theBadgeCountsEveryDeviceAndForgetsOneRemoved() async {
    let recorder = Recorder()
    let watcher = WaitingWatcher(sink: recorder)
    let (one, _) = device(
      "d1", name: "Mac", sessions: [F.session(id: "s1", console: "c1", title: "A", status: "waiting_user")])
    let (two, _) = device(
      "d2", name: "Server", sessions: [F.session(id: "s2", console: "c1", title: "B", status: "waiting_user")])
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

@Suite struct HeldBadgeTests {
  @Test func aCountWantedBeforeNotificationsAreAllowedIsSetOnceTheyAre() {
    var badge = HeldBadge()
    #expect(badge.want(1, allowed: false) == nil)
    #expect(badge.want(2, allowed: false) == nil)
    #expect(badge.permission(allowed: false) == nil)
    #expect(badge.permission(allowed: true) == 2)
    #expect(badge.permission(allowed: true) == nil)
  }

  @Test func aCountIsSetOnlyWhenItChanges() {
    var badge = HeldBadge()
    #expect(badge.want(1, allowed: true) == 1)
    #expect(badge.want(1, allowed: true) == nil)
    #expect(badge.want(0, allowed: true) == 0)
  }
}
