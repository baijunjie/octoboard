import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// A client of this generation keeps working against every daemon of it (`docs/conventions/protocol-and-contracts.md`),
/// reading a field a released daemon does not send with the meaning that daemon had. The first release of generation 7
/// (0.2.0-beta.2, `apps/ios/protocol-baseline/`) and the releases after it leave out a session's `status_changed_at`;
/// what else is left to read as absent is the queue a snapshot may leave out and the settings not yet received.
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

  @Test func aSessionFromADaemonThatDoesNotSayWhenItEnteredItsStatusTiesOnIt() throws {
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

  @Test func settingsNotYetReceivedNotifyAsADaemonWithoutTheSwitches() {
    let none: ControlOutput.Settings? = nil
    #expect(none.notifiesSessionWaiting && none.notifiesScheduledTaskFailed)
    #expect(!none.notifiesScheduledTaskConditionNotMet && !none.notifiesScheduledTaskStarted)
  }
}
