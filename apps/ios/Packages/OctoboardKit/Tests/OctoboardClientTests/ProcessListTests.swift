import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private func tree(
  _ id: String, session: String? = nil, startedAt: Int, kept: Bool = false, keepable: Bool = true,
  reason: ControlOutput.UnkeepableReason? = nil
) -> ControlOutput.ProcessTree {
  ControlOutput.ProcessTree(
    id: id, sessionId: session, kept: kept, command: "cmd \(id)", cwd: "/p", cwdMissing: false, startedAt: startedAt,
    processCount: 1, memoryBytes: 1, ports: [], keepable: keepable, unkeepableReason: reason)
}

@Suite struct ProcessListTests {
  @Test func sessionGroupsComeInTheOrderOfTheirOldestTreeThenTheProjectProcesses() {
    let sections = ProcessList.sections([
      tree("a", session: "s2", startedAt: 30),
      tree("left", startedAt: 5),
      tree("b", session: "s1", startedAt: 20),
      tree("c", session: "s2", startedAt: 10),
      tree("kept", startedAt: 1, kept: true),
    ])
    #expect(sections.sessions.map(\.session) == ["s2", "s1"])
    #expect(sections.sessions[0].trees.map(\.id) == ["c", "a"])
    #expect(sections.project.map(\.id) == ["kept", "left"])
  }

  @Test func aSessionFilteredOnListsOnlyItsTreesAndNoProjectProcesses() {
    let sections = ProcessList.sections(
      [tree("a", session: "s1", startedAt: 1), tree("b", session: "s2", startedAt: 2), tree("p", startedAt: 3)],
      filter: "s2")
    #expect(sections.sessions.map(\.session) == ["s2"])
    #expect(sections.project.isEmpty)
  }

  @Test func keepIsOfferedOnlyOnAProjectSessionsTree() {
    #expect(ProcessList.offersKeep(tree("a", session: "s1", startedAt: 1), inProjectPanel: true))
    #expect(!ProcessList.offersKeep(tree("a", session: "s1", startedAt: 1), inProjectPanel: false))
    #expect(!ProcessList.offersKeep(tree("p", startedAt: 1), inProjectPanel: true))
  }

  @Test func whyATreeCannotBeKeptIsTheRefusalsSentence() {
    #expect(ProcessList.unkeepableKey(tree("a", startedAt: 1)) == nil)
    #expect(
      ProcessList.unkeepableKey(tree("a", startedAt: 1, keepable: false, reason: .agentConsole))
        == "daemon.process_shares_agent_console")
    #expect(
      ProcessList.unkeepableKey(tree("a", startedAt: 1, keepable: false, reason: .agentCommandGroup))
        == "daemon.process_in_agent_command_group")
    #expect(
      ProcessList.unkeepableKey(tree("a", startedAt: 1, keepable: false, reason: .unrecognized("new")))
        == "processes.unkeepable")
  }

  @Test func theRequestAsksForTheSessionOrTheProject() {
    #expect(ProcessList.request(project: "p", session: nil) == .listProcesses(.init(projectId: "p")))
    #expect(ProcessList.request(project: "p", session: "s") == .listProcesses(.init(sessionId: "s")))
    let data = try? JSONEncoder().encode(ControlInput.Request(body: ProcessList.request(project: "p", session: nil)))
    let json = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
    #expect(json.contains("\"project_id\":\"p\""))
    #expect(json.contains("\"type\":\"list_processes\""))
  }
}
