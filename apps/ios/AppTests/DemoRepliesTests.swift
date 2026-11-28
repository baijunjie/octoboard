import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

#if DEBUG
  /// The demo laptop's replies are events the app decodes, as the daemon's are (`apps/daemon/PROTOCOL.md`): a frame
  /// the protocol does not take stops the demo app (`ScriptedConnection.deliver`), so each reply is read back decoded.
  /// The process counts agree with the trees the Processes panels list, and a scheduled task or memory entry the demo
  /// does not hold is refused with the daemon's code, naming it in `params`.
  @MainActor
  @Suite(.serialized, .timeLimit(.minutes(1))) struct DemoRepliesTests {
    @Test func theProcessCountsDecodeWithTheMemoryOfTheTreesThePanelsList() async throws {
      let wire = DemoWire()
      defer { wire.stop() }
      let asked = wire.request(.listAllProcesses)
      DemoSettingsData.reply(asked, on: wire.connection)
      guard case .allProcessesListed(let listed) = await wire.next() else {
        Issue.record("not an all_processes_listed")
        return
      }
      #expect(listed.id == asked.id)
      #expect(
        listed.counts.compactMap { $0.projectId ?? $0.sessionId } == ["s-coord", "p-octoboard", "p-website", "p-notes"])
      #expect(listed.counts.allSatisfy { $0.trees > 0 && $0.memoryBytes > 0 })

      // `s-coord`'s and `p-octoboard`'s counts are the trees each one's Processes panel lists.
      let panels: [ControlInput.RequestBody] = [
        .listProcesses(.init(sessionId: "s-coord")), .listProcesses(.init(projectId: "p-octoboard")),
      ]
      for (count, panelRequest) in zip(listed.counts.prefix(2), panels) {
        #expect(DemoProcesses.answer(wire.request(panelRequest), on: wire.connection))
        guard case .processesListed(let panel) = await wire.next() else {
          Issue.record("not a processes_listed")
          return
        }
        #expect(count.trees == panel.trees.count)
        #expect(count.memoryBytes == panel.trees.reduce(0) { $0 + $1.memoryBytes })
      }
    }

    @Test func aUsedResetCreditDecodesAndRefreshesTheQuotas() async throws {
      let wire = DemoWire()
      defer { wire.stop() }
      let asked = wire.request(.useResetCredit(.init(agent: "codex", account: .null)))
      DemoSettingsData.reply(asked, on: wire.connection)
      guard case .resetCreditUsed(let used) = await wire.next() else {
        Issue.record("not a reset_credit_used")
        return
      }
      #expect(used.id == asked.id)
      guard case .accountQuotasUpdated(let quotas) = await wire.next() else {
        Issue.record("not an account_quotas_updated")
        return
      }
      #expect(quotas.accountQuotas.contains { $0.agent == "codex" })
    }

    @Test(arguments: [
      ControlInput.RequestBody.setScheduledTaskEnabled(.init(task: "t-gone", enabled: false)),
      .updateScheduledTask(.init(task: "t-gone", prompt: "Check the build")),
      .deleteScheduledTask(.init(task: "t-gone")),
    ])
    func aScheduledTaskNotHeldIsRefusedAsTheDaemonRefusesIt(_ body: ControlInput.RequestBody) async throws {
      let wire = DemoWire()
      defer { wire.stop() }
      let asked = wire.request(body)
      #expect(DemoTasksAndMemory.answer(asked, on: wire.connection))
      let error = try #require(wire.refusal(await wire.next()))
      #expect(error.id == asked.id)
      #expect(error.code == "unknown_scheduled_task")
      #expect(error.message == "unknown scheduled task t-gone")
      #expect(error.params == ["task": "t-gone"])
    }

    @Test(arguments: [
      ControlInput.RequestBody.readMemory(.init(console: "c-octo", memory: "m-gone")),
      .saveMemory(.init(console: "c-octo", memory: "m-gone", summary: "Gone", content: "Gone")),
      .deleteMemory(.init(console: "c-octo", memory: "m-gone")),
    ])
    func aMemoryEntryNotHeldIsRefusedAsTheDaemonRefusesIt(_ body: ControlInput.RequestBody) async throws {
      let wire = DemoWire()
      defer { wire.stop() }
      let asked = wire.request(body)
      #expect(DemoTasksAndMemory.answer(asked, on: wire.connection))
      let error = try #require(wire.refusal(await wire.next()))
      #expect(error.id == asked.id)
      #expect(error.code == "unknown_memory")
      #expect(error.message == "the memory has no entry m-gone")
      #expect(error.params == ["memory": "m-gone"])
    }
  }
#endif
