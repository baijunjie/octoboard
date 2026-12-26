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
    @Test func demoFilesStayWithinTheSelectedProject() async {
      let wire = DemoWire()
      defer { wire.stop() }
      let roots = ["p-website": "/home/dev/website", "p-new-1": "/tmp/empty"]
      func ask(_ body: ControlInput.BrowseBody) async -> ControlOutput.Event {
        DemoFiles.answer(.init(body: body, id: "files"), on: wire.connection) { roots[$0] }
        return await wire.next()
      }

      let site = "p-website"
      guard case .projectSource(let source) = await ask(.getProjectSource(.init(project: site))),
        case .projectDir(let directory) = await ask(.listProjectDir(.init(project: site, path: ""))),
        case .projectFileMatches(let matches) = await ask(.searchProjectFiles(.init(project: site, query: ""))),
        case .projectFile(let file) = await ask(.readProjectFile(.init(project: site, path: "pages/features.md"))),
        case .projectDir(let empty) = await ask(.listProjectDir(.init(project: "p-new-1", path: "")))
      else {
        Issue.record("Expected the website files and an empty new project")
        return
      }
      #expect(source.source.project == site)
      #expect(source.source.root == roots[site])
      #expect(source.source.git == nil)
      #expect(directory.project == site)
      #expect(directory.rootId == source.source.rootId)
      #expect(directory.entries.map(\.name) == ["pages"])
      #expect(matches.project == site)
      #expect(matches.paths == ["pages/features.md"])
      #expect(file.project == site)
      #expect(file.file.text?.contains("Features") == true)
      #expect(empty.entries.isEmpty)
      #expect(empty.rootId != directory.rootId)

      guard case .ack = await ask(.searchProjectContent(.init(project: site, search: "find", query: "Features"))),
        case .projectContentMatches(let batch) = await wire.next(),
        case .projectContentSearchEnded(let end) = await wire.next()
      else {
        Issue.record("Expected a complete website content search")
        return
      }
      #expect(batch.project == site)
      #expect(batch.matches.map(\.path) == matches.paths)
      #expect(end.project == site)
      #expect(end.matches == 1)

      let missing = await ask(.readProjectFile(.init(project: site, path: "logs/huge.log")))
      #expect(wire.refusal(missing)?.code == "file_not_found")
      let range = await ask(
        .readFileRange(.init(file: .project(.init(project: site, path: "logs/huge.log")), offset: 0, length: 1)))
      #expect(wire.refusal(range)?.code == "file_not_found")
      let unknown = await ask(.getProjectSource(.init(project: "p-octoboard")))
      #expect(wire.refusal(unknown)?.code == "unknown_project")
      #expect(wire.refusal(unknown)?.params["project"] == "p-octoboard")
    }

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

    @Test func refreshingAccountUsageAcknowledgesAndDeliversReadings() async throws {
      let wire = DemoWire()
      defer { wire.stop() }
      let asked = wire.request(.refreshAccountQuotas(.init()))
      DemoSettingsData.reply(asked, on: wire.connection)
      guard case .ack(let ack) = await wire.next(), case .accountQuotasUpdated(let quotas) = await wire.next() else {
        Issue.record("Expected a refresh acknowledgement and updated usage")
        return
      }
      #expect(ack.id == asked.id)
      #expect(quotas.accountQuotas.contains { $0.agent == "codex" && $0.resetCredits != nil })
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
      ControlInput.RequestBody.readMemory(.init(workspace: "c-octo", memory: "m-gone")),
      .saveMemory(.init(workspace: "c-octo", memory: "m-gone", summary: "Gone", content: "Gone")),
      .deleteMemory(.init(workspace: "c-octo", memory: "m-gone")),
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
