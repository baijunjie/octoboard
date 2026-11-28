import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// A client of this generation keeps working against every daemon of it (`docs/standards/protocol-and-contracts.md`),
/// reading a field a released daemon does not send with the meaning that daemon had. A snapshot can omit queues,
/// and the settings are absent until the first snapshot arrives.
@MainActor
@Suite struct ReleasedDaemonTests {
  @Test func aSnapshotOfTheFirstReleaseOfTheGenerationIsTaken() throws {
    let store = DeviceStore()
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(
            sessions: [F.session(id: "s1", console: "c1", project: "p1", title: "A")],
            providers: [F.provider(id: "claude", label: "Claude Code")]
          ).utf8)))
    #expect(store.hasSnapshot)
    #expect(store.sessions["s1"] != nil)
    #expect(store.providers.map(\.id) == ["claude"])
    #expect(store.host?.application == false)
  }

  @Test func aSnapshotWithNoQueuesOffersNoQueue() throws {
    let store = DeviceStore()
    store.apply(
      try JSONDecoder().decode(ControlOutput.Event.self, from: Data(F.snapshot().utf8)))
    #expect(!store.queueOffered)
  }

  @Test func aSessionWhoseStatusTimeIsZeroTiesOnIt() throws {
    let store = DeviceStore()
    store.apply(
      try JSONDecoder().decode(
        ControlOutput.Event.self,
        from: Data(
          F.snapshot(sessions: [
            F.session(id: "s1", console: "c1", title: "A", startedAt: 5),
            F.session(id: "s2", console: "c1", title: "B", startedAt: 9, ["status_changed_at": 12]),
          ]).utf8)))
    #expect(store.sessions["s1"]?.statusEnteredAt == 0)
    #expect(store.sessions["s2"]?.statusEnteredAt == 12)
  }

}

/// What a released daemon of the generation offers by its version alone: the Import sheet inspects a source from
/// 0.2.1, and sends it in one step to an older daemon.
@Suite struct ReleasedDaemonVersionTests {
  @Test(arguments: [
    ("0.2.1", true), ("0.2.2", true), ("0.3.0", true), ("1.0.0", true), ("0.2.10", true), ("0.2.1+local", true),
    ("0.2.2-beta.1", true), ("0.2.0", false), ("0.2.0-beta.4", false), ("0.2.1-beta.1", false), ("0.1.9", false),
    ("dev", false), ("", false), ("v0.2.1", false),
  ])
  func aDaemonInspectsSourcesFrom021(version: String, inspects: Bool) {
    #expect(DaemonVersion(daemonVersion: version, generation: 7).offersSourceInspection == inspects)
  }
}
