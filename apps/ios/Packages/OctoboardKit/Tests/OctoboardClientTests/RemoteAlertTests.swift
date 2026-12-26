import Foundation
import OctoboardTestSupport
import OctoboardTransport
import Testing

@testable import OctoboardClient

@MainActor
@Suite(.timeLimit(.minutes(1))) struct RemoteAlertTests {
  private let phone = RemotePhone()

  private func fields(_ changes: [String: Any?] = [:]) -> [AnyHashable: Any] {
    var fields: [String: Any] = [
      "v": 1, "binding": "binding-1", "occurrence": "33333333-3333-4333-8333-333333333333", "kind": "waiting",
    ]
    for (key, value) in changes { fields[key] = value }
    return ["aps": ["alert": ["loc-key": "remote_notification.waiting"]], "octoboard": fields]
  }

  @Test func aPayloadIsReadOnlyWhenEveryFieldIsKnown() {
    let alert = RemoteAlert(userInfo: fields())
    #expect(alert?.binding == "binding-1" && alert?.kind == .waiting)
    #expect(RemoteAlert(userInfo: ["session": "s1"]) == nil)
    #expect(RemoteAlert(userInfo: fields(["v": 2])) == nil)
    #expect(RemoteAlert(userInfo: fields(["kind": "delete_everything"])) == nil)
    #expect(RemoteAlert(userInfo: fields(["binding": "../secret"])) == nil)
    #expect(RemoteAlert(userInfo: fields(["occurrence": ""])) == nil)
    #expect(RemoteAlert(userInfo: fields(["occurrence": nil as Any?])) == nil)
    #expect(RemoteAlert(userInfo: fields(["binding": 7])) == nil)
  }

  @Test func aTapWaitsForUnlockThenConnectsThenAsksThatDevice() async {
    let route = RemoteAlertRoute(host: phone.host)
    route.open(remoteAlert(), on: "mac")
    #expect(await route.advance(unlocked: { false }) { _ in phone.client } == .wait)
    #expect(phone.host.resolved.isEmpty)
    #expect(await route.advance(unlocked: { true }) { _ in nil } == .connect(device: "mac"))
    // Asked once: the connection under way is waited for.
    #expect(await route.advance(unlocked: { true }) { _ in nil } == .wait)
    await phone.connect()
    var asked: [String] = []
    let step = await route.advance(unlocked: { true }) { id in
      asked.append(id)
      return phone.client
    }
    #expect(step == .session(device: "mac", "s1"))
    #expect(Set(asked) == ["mac"])
    #expect(phone.host.resolved == [remoteAlert()])
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .wait)
  }

  @Test func revocationDuringResolutionCancelsNavigation() async {
    await phone.connect()
    let subscriptions = phone.launch()
    #expect(await subscriptions.connectWithPermission("mac"))
    let route = RemoteAlertRoute(host: phone.host) { alert, device in
      subscriptions.device(of: alert.binding) == device
    }
    phone.host.whileResolving = { subscriptions.becameActive(allowed: false) }
    route.open(remoteAlert(), on: "mac")
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .wait)
    #expect(route.target == nil)
  }

  @Test func aTapIsFollowedOnce() async {
    await phone.connect()
    let route = RemoteAlertRoute(host: phone.host)
    #expect(route.open(remoteAlert(), on: "mac"))
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .session(device: "mac", "s1"))
    #expect(!route.open(remoteAlert(), on: "mac"))
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .wait)
  }

  private func tapLocal(_ leadsTo: RemoteAlertRoute.Step, on route: RemoteAlertRoute) {
    switch leadsTo {
    case .session(let device, let id): route.open(session: id, on: device)
    case .task(let device, let id): route.open(task: id, on: device)
    default: Issue.record("A local notification leads to a session or a task.")
    }
  }

  @Test(arguments: [RemoteAlertRoute.Step.session(device: "mac", "s1"), .task(device: "mac", "t1")])
  func aLocalTapNeedsNoRemoteHostAndWaitsForUnlockAndItsDevice(leadsTo: RemoteAlertRoute.Step) async {
    let route = RemoteAlertRoute(host: nil)
    tapLocal(leadsTo, on: route)
    // A remote alert is still not followed without a host, and takes nothing from the local tap.
    #expect(!route.open(remoteAlert(), on: "mac"))
    #expect(await route.advance(unlocked: { false }) { _ in nil } == .wait)
    #expect(await route.advance(unlocked: { true }) { _ in nil } == .connect(device: "mac"))
    // Asked once: the connection under way is waited for.
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .wait)

    // A connection that fails keeps the target for the retry.
    phone.link.failNextAttempts([.authenticationFailed(detail: "Denied")])
    phone.client.start()
    await eventually { phone.client.state == .disconnected(.link(.authenticationFailed(detail: "Denied"))) }
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .wait)
    phone.client.retry()
    await eventually { phone.client.isConnected }

    var asked: [String] = []
    let step = await route.advance(unlocked: { true }) { id in
      asked.append(id)
      return phone.client
    }
    #expect(step == leadsTo)
    #expect(asked == ["mac"])
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .wait)
  }

  @Test func theNewestTapIsTheOneFollowed() async {
    await phone.connect()
    let route = RemoteAlertRoute(host: phone.host)
    let client: (String) -> DeviceClient? = { $0 == "mac" ? phone.client : nil }

    route.open(session: "s1", on: "laptop")
    route.open(task: "t1", on: "mac")
    #expect(await route.advance(unlocked: { true }, client: client) == .task(device: "mac", "t1"))
    #expect(await route.advance(unlocked: { true }, client: client) == .wait)

    route.open(remoteAlert(), on: "mac")
    route.open(session: "s2", on: "mac")
    #expect(await route.advance(unlocked: { true }, client: client) == .session(device: "mac", "s2"))
    #expect(phone.host.resolved.isEmpty)

    route.open(session: "s2", on: "mac")
    route.open(remoteAlert(occurrence: "occurrence-000002"), on: "mac")
    #expect(await route.advance(unlocked: { true }, client: client) == .session(device: "mac", "s1"))
    #expect(await route.advance(unlocked: { true }, client: client) == .wait)

    // A local tap made while the daemon is asked about a remote alert replaces it.
    phone.host.whileResolving = { route.open(task: "t2", on: "mac") }
    route.open(remoteAlert(occurrence: "occurrence-000003"), on: "mac")
    #expect(await route.advance(unlocked: { true }, client: client) == .task(device: "mac", "t2"))
    #expect(await route.advance(unlocked: { true }, client: client) == .wait)
  }

  @Test(arguments: [RemoteTarget.gone, .unknown, .session("other")])
  func aTargetThatIsNotThereIsReported(target: RemoteTarget) async {
    await phone.connect()
    phone.host.target = target
    let route = RemoteAlertRoute(host: phone.host)
    route.open(remoteAlert(), on: "mac")
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .missing(device: "mac"))
  }

  @Test func aDaemonThatDoesNotAnswerKeepsTheTargetForTheNextSnapshot() async {
    await phone.connect()
    phone.host.target = nil
    let route = RemoteAlertRoute(host: phone.host)
    route.open(remoteAlert(), on: "mac")
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .wait)
    phone.host.target = .session("s1")
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .session(device: "mac", "s1"))
  }

  @Test func goingElsewhereOrLockingWhileTheDaemonIsAskedOpensNothing() async {
    await phone.connect()
    let route = RemoteAlertRoute(host: phone.host)
    route.open(remoteAlert(), on: "mac")
    phone.host.whileResolving = { route.abandon(unlessOn: "other") }
    #expect(await route.advance(unlocked: { true }) { _ in phone.client } == .wait)

    var locked = false
    phone.host.whileResolving = { locked = true }
    route.open(remoteAlert(occurrence: "occurrence-000002"), on: "mac")
    #expect(await route.advance(unlocked: { !locked }) { _ in phone.client } == .wait)
    locked = false
    phone.host.whileResolving = {}
    #expect(await route.advance(unlocked: { !locked }) { _ in phone.client } == .session(device: "mac", "s1"))
  }

  @Test func theSessionOfAWaitIsLookedUpOnlyWithinTheLimit() async {
    await phone.connect()
    let route = RemoteAlertRoute(host: phone.host)
    let time = ManualTime()
    let never: @Sendable () async -> Void = { await time.sleep(.seconds(2)) }
    #expect(await route.session(of: remoteAlert(), on: phone.client, limit: never) == "s1")
    #expect(await route.session(of: remoteAlert(.runFailed), on: phone.client, limit: never) == nil)
    phone.host.target = nil
    #expect(await route.session(of: remoteAlert(), on: phone.client, limit: never) == nil)
  }

  @Test func theAppIsNotSignedForRemoteNotifications() throws {
    let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let project = try String(contentsOf: app.appendingPathComponent("project.yml"), encoding: .utf8)
    #expect(!project.contains("aps-environment"))
    #expect(!project.localizedCaseInsensitiveContains("remote-notification"))
    let files = FileManager.default.enumerator(at: app.appendingPathComponent("App"), includingPropertiesForKeys: nil)
    for case let file as URL in try #require(files) where ["entitlements", "plist"].contains(file.pathExtension) {
      let text = try String(contentsOf: file, encoding: .utf8)
      #expect(!text.contains("aps-environment") && !text.contains("remote-notification"))
    }
  }
}
