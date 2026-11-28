import Foundation
import OctoboardProtocol
import OctoboardTestSupport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// What the app asks a daemon about remote notifications, in the frames of its control connection.
@MainActor
@Suite(.timeLimit(.minutes(1))) struct DaemonRemoteHostTests {
  private let host = DaemonRemoteHost()
  private static let service: F.Fields = [
    "origin": approvedService.origin, "topic": approvedService.topic, "environment": "sandbox",
  ]

  /// A connected client of a daemon that names `service` and answers every request with `reply`, under its id.
  private func connected(service: F.Fields? = Self.service, reply: F.Fields = [:]) async -> (DeviceClient, ScriptedLink)
  {
    let link = ScriptedLink(deviceID: "mac") { connection in
      connection.setOnSend { request, connection in
        connection.deliver(F.frame(F.merged(reply, ["id": request.id ?? ""])))
      }
      connection.deliver(F.snapshot(pushService: service))
    }
    let client = DeviceClient(id: "mac", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
    client.start()
    await eventually { client.state == .connected }
    return (client, link)
  }

  nonisolated private static func binding(_ state: String, sending: String = "ready", of binding: String = "b1")
    -> F.Fields
  {
    ["type": "push_binding", "binding": binding, "state": state, "sending": sending]
  }

  nonisolated private static func occurrence(
    _ state: String, session: String? = nil, task: String? = nil, of occurrence: String = "o1"
  ) -> F.Fields {
    [
      "type": "push_occurrence", "binding": "b1", "occurrence": occurrence, "state": state,
      "session": session.map { $0 as any Sendable } ?? NSNull(), "task": task.map { $0 as any Sendable } ?? NSNull(),
    ]
  }

  @Test func theSnapshotSaysWhichServiceTheDaemonSendsThrough() async {
    let (named, _) = await connected()
    #expect(host.capability(of: named) == approvedService)
    let (without, _) = await connected(service: nil)
    #expect(host.capability(of: without) == nil)
    let (unknown, _) = await connected(service: F.merged(Self.service, ["environment": "staging"]))
    #expect(host.capability(of: unknown) == nil)
  }

  @Test func pairingAsksForTheInstallationAndNamesNoAddress() async throws {
    let (client, link) = await connected(
      reply: ["type": "push_binding_created", "binding": "b1", "grant_expires_at": 1_800_000_600_000])
    let grant = try await host.pair(client, installation: "key")
    #expect(grant == RemoteGrant(capability: approvedService, binding: "b1"))
    #expect(link.current?.sent.map(\.body) == [.createPushBinding(.init(installation: "key"))])
  }

  @Test func aDaemonThatNamesNoServiceIsNotAskedToPair() async {
    let (client, link) = await connected(service: nil)
    await #expect(throws: RemoteHostUnavailable()) { try await host.pair(client, installation: "key") }
    #expect(link.current?.sent.isEmpty == true)
  }

  @Test func aRefusalIsNoGrant() async {
    let (client, _) = await connected(
      reply: ["type": "error", "code": "push_binding_unavailable", "message": "No.", "params": F.Fields()])
    await #expect(throws: RemoteHostUnavailable()) { try await host.pair(client, installation: "key") }
  }

  @Test(arguments: [
    ("active", "ready", RemoteBindingState.active(ready: true)), ("active", "degraded", .active(ready: false)),
    ("active", "halted", .active(ready: false)), ("active", "later", .active(ready: false)),
    ("needs_token", "ready", .needsToken), ("revoking", "ready", .ended), ("revoked", "ready", .ended),
    ("expired", "ready", .ended), ("unknown", "halted", .unknown), ("pending", "ready", .unrecognized),
    ("later", "ready", .unrecognized),
  ])
  func aReportIsAnsweredWithWhereTheBindingStands(state: String, sending: String, expected: RemoteBindingState)
    async throws
  {
    let (client, link) = await connected(reply: Self.binding(state, sending: sending))
    let held = RelayBinding(generation: 3, expiresAt: Date(timeIntervalSince1970: 1_800_000_000))
    #expect(try await host.report(client, binding: "b1", state: held) == expected)
    // In milliseconds, as every instant of the protocol.
    #expect(
      link.current?.sent.map(\.body) == [
        .updatePushBinding(.init(binding: "b1", generation: 3, expiresAt: 1_800_000_000_000))
      ])
  }

  @Test func unbindingAsksTheDaemonToRevoke() async throws {
    let (client, link) = await connected(reply: Self.binding("revoking"))
    try await host.unbind(client, binding: "b1")
    #expect(link.current?.sent.map(\.body) == [.revokePushBinding(.init(binding: "b1"))])
  }

  @Test(arguments: [
    (Self.occurrence("current", session: "s1"), RemoteTarget.session("s1")),
    (Self.occurrence("over", session: "s1"), .session("s1")),
    (Self.occurrence("current", task: "t1"), .task("t1")), (Self.occurrence("gone"), .gone),
    (Self.occurrence("unknown"), .unknown),
    (Self.occurrence("later"), .unknown), (Self.occurrence("current"), .unknown),
  ])
  func anAlertLeadsWhereTheDaemonSays(reply: ProtocolFixtures.Fields, expected: RemoteTarget) async throws {
    let (client, link) = await connected(reply: reply)
    let alert = remoteAlert(binding: "b1", occurrence: "o1")
    #expect(try await host.resolve(client, alert: alert) == expected)
    #expect(link.current?.sent.map(\.body) == [.getPushOccurrence(.init(binding: "b1", occurrence: "o1"))])
  }

  @Test func anAnswerAboutSomethingElseIsNone() async {
    let (client, _) = await connected(reply: Self.binding("active", of: "b2"))
    await #expect(throws: RemoteHostUnavailable()) { try await host.unbind(client, binding: "b1") }
    let (other, _) = await connected(reply: Self.occurrence("current", session: "s1", of: "o2"))
    await #expect(throws: RemoteHostUnavailable()) {
      try await host.resolve(other, alert: remoteAlert(binding: "b1", occurrence: "o1"))
    }
  }
}
