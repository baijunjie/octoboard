import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func editedProject(_ fields: F.Fields = [:]) throws -> ControlOutput.Project {
  try JSONDecoder().decode(
    ControlOutput.Project.self, from: Data(F.frame(F.project(id: "p1", workspace: "c1", name: "api", fields)).utf8))
}

private func editedWorkspace(_ fields: F.Fields = [:]) throws -> ControlOutput.Workspace {
  try JSONDecoder().decode(
    ControlOutput.Workspace.self, from: Data(F.frame(F.workspace(id: "c1", name: "Work", fields)).utf8))
}

private func conflict(fields: String, versions: String) -> DaemonError {
  DaemonError(
    code: "write_conflict", params: ["fields": fields, "versions": versions], message: "changed elsewhere")
}

@Suite struct ConcurrentEditTests {
  @Test func aConflictNamesItsFieldsAndTheirCurrentVersions() throws {
    let named = try #require(WriteConflict(conflict(fields: "name,tags", versions: #"{"name":4,"tags":9,"x":1}"#)))
    #expect(named.fields == ["name", "tags"])
    #expect(named.versions == ["name": 4, "tags": 9])
    #expect(WriteConflict(DaemonError(code: "other", message: "")) == nil)
  }

  @Test func versionsThatAreNotWholeNumbersNameNothing() throws {
    #expect(try #require(WriteConflict(conflict(fields: "name", versions: "oops"))).versions.isEmpty)
    #expect(try #require(WriteConflict(conflict(fields: "name", versions: #"{"name":"3"}"#))).versions.isEmpty)
    #expect(try #require(WriteConflict(conflict(fields: "name", versions: #"{"name":true}"#))).versions.isEmpty)
  }

  @Test func theStoreHasReachedAConflictOnceEveryNamedVersionIsCurrent() throws {
    let named = try #require(WriteConflict(conflict(fields: "name,tags", versions: #"{"name":4,"tags":9}"#)))
    #expect(!named.isReached(by: ["name": 4]))
    #expect(!named.isReached(by: ["name": 4, "tags": 8]))
    #expect(named.isReached(by: ["name": 5, "tags": 9]))
    #expect(!named.isReached(by: nil))
    // A field whose version the refusal does not name cannot hold the form back.
    let unnamed = WriteConflict(fields: ["name"], versions: [:])
    #expect(unnamed.isReached(by: nil))
  }

  @Test func aRefusalWaitsOnlyWhileTheStoreIsBehind() {
    var pending = PendingConflict()
    pending.refused(conflict(fields: "name", versions: #"{"name":4}"#), current: ["name": 4])
    #expect(!pending.isWaiting)
    pending.refused(conflict(fields: "name", versions: #"{"name":4}"#), current: ["name": 3])
    #expect(pending.isWaiting)
    pending.observe(current: ["name": 3])
    #expect(pending.isWaiting)
    pending.observe(current: ["name": 4])
    #expect(!pending.isWaiting)
    pending.refused(DaemonError(code: "path_not_found", message: ""), current: [:])
    #expect(!pending.isWaiting)
  }

  @Test func theBaseVersionsLeaveOutWhatTheFormHasNoVersionOf() {
    #expect(ConcurrentEdit.baseVersions(["a": 1, "b": 2], for: ["a", "c"]) == ["a": 1])
    #expect(ConcurrentEdit.baseVersions(["a": 1], for: ["c"]) == nil)
  }

  @Test func aPathIsTakenApart() {
    let launch = FieldPath("launch.claude.compatibility.fable")
    #expect(launch.field == "launch")
    #expect(launch.member == "claude")
    #expect(launch.key == "compatibility")
    #expect(launch.setting == "fable")
    #expect(FieldPath("name").member == nil)
  }
}

@Suite struct ConcurrentEditProjectFollowTests {
  @Test func aFieldChangedElsewhereShowsTheCurrentValueEvenWhereTheUserEditedIt() throws {
    let first = try editedProject(["versions": ["name": 1, "tags": 1, "description": 1]])
    var read = ProjectDraft(editing: first)
    var draft = read
    var versions = first.versions
    draft.tags = ["mine"]
    draft.description = "mine too"
    let moved = try editedProject([
      "name": "renamed", "tags": ["theirs"], "versions": ["name": 2, "tags": 2, "description": 1],
    ])
    let edited = ProjectForm.follow(&draft, read: &read, versions: &versions, stored: moved)
    // Only a field the user had edited is worth telling them of; the untouched name is replaced without a word.
    #expect(edited == ["tags"])
    #expect(draft.name == "renamed")
    #expect(draft.tags == ["theirs"])
    // Their other edit stays, and every field is now based on the version the store holds.
    #expect(draft.description == "mine too")
    #expect(versions == ["name": 2, "tags": 2, "description": 1])
    #expect(read.tags == ["theirs"])
  }

  @Test func aVersionThatMovedOverTheSameValueKeepsTheEditAndOnlyRebases() throws {
    let first = try editedProject(["versions": ["name": 1]])
    var read = ProjectDraft(editing: first)
    var draft = read
    var versions = first.versions
    draft.name = "mine"
    let restarted = try editedProject(["versions": ["name": 7]])
    let edited = ProjectForm.follow(&draft, read: &read, versions: &versions, stored: restarted)
    #expect(edited.isEmpty)
    #expect(draft.name == "mine")
    #expect(versions["name"] == 7)
    // The write that follows is based on the new version, so the daemon does not refuse it.
    guard
      case .updateProject(let update)? = ProjectForm.updateRequest(
        draft, read: read, project: "p1", versions: versions)
    else {
      Issue.record("no update")
      return
    }
    #expect(update.baseVersions == ["name": 7])
  }

  @Test func theNewPerAgentFieldsFollowToo() throws {
    let first = try editedProject([
      "launch": ["claude": ["model": "opus", "compatibility": F.Fields()] as F.Fields],
      "versions": [
        "accounts.claude": 1, "launch.claude.model": 1, "launch.claude.compatibility.fable": 1,
        "git_workflow.delivery": 1,
      ],
    ])
    var read = ProjectDraft(editing: first)
    var draft = read
    var versions = first.versions
    AgentLaunches.setModel(&draft.launch, agent: "claude", "sonnet")
    draft.gitWorkflow.delivery = .merge
    let moved = try editedProject([
      "accounts": ["claude": ["kind": "default"]],
      "launch": ["claude": ["model": "haiku", "compatibility": ["fable": true] as F.Fields] as F.Fields],
      "git_workflow": ["delivery": "ask"],
      "versions": [
        "accounts.claude": 2, "launch.claude.model": 2, "launch.claude.compatibility.fable": 2,
        "git_workflow.delivery": 2,
      ],
    ])
    let edited = ProjectForm.follow(&draft, read: &read, versions: &versions, stored: moved)
    #expect(Set(edited) == ["launch.claude.model", "git_workflow.delivery"])
    #expect(draft.accounts["claude"] == .default)
    #expect(AgentLaunches.launch(draft.launch, "claude").model == "haiku")
    #expect(AgentLaunches.launch(draft.launch, "claude").compatibility == ["fable": true])
    #expect(draft.gitWorkflow.delivery == .ask)
    #expect(versions["launch.claude.compatibility.fable"] == 2)
    #expect(versions["git_workflow.delivery"] == 2)
  }
}

@Suite struct ConcurrentEditWorkspaceFollowTests {
  @Test func aFieldChangedElsewhereShowsTheCurrentValueAndKeepsTheOtherEdits() throws {
    let first = try editedWorkspace(["versions": ["name": 1, "default_agent": 1]])
    var read = WorkspaceDraft(editing: first)
    var draft = read
    var versions = first.versions
    draft.name = "Mine"
    draft.defaultAgent = "grok"
    let moved = try editedWorkspace([
      "name": "Work", "default_agent": "codex", "versions": ["name": 1, "default_agent": 2],
    ])
    let edited = WorkspaceForm.follow(&draft, read: &read, versions: &versions, stored: moved)
    #expect(edited == ["default_agent"])
    #expect(draft.name == "Mine")
    #expect(draft.defaultAgent == "codex")
    #expect(versions == ["name": 1, "default_agent": 2])
  }

  @Test func theNewPerAgentFieldsFollowToo() throws {
    let first = try editedWorkspace([
      "versions": [
        "accounts.claude": 1, "launch.claude.effort": 1, "project_session_launch.claude.model": 1,
      ]
    ])
    var read = WorkspaceDraft(editing: first)
    var draft = read
    var versions = first.versions
    draft.accounts["claude"] = "mine"
    AgentLaunches.setModel(&draft.projectLaunch, agent: "claude", "mine")
    let moved = try editedWorkspace([
      "accounts": ["claude": "theirs"],
      "launch": ["claude": ["effort": "high", "compatibility": F.Fields()] as F.Fields],
      "project_session_launch": ["claude": ["model": "theirs", "compatibility": F.Fields()] as F.Fields],
      "versions": [
        "accounts.claude": 2, "launch.claude.effort": 2, "project_session_launch.claude.model": 2,
      ],
    ])
    let edited = WorkspaceForm.follow(&draft, read: &read, versions: &versions, stored: moved)
    #expect(Set(edited) == ["accounts.claude", "project_session_launch.claude.model"])
    #expect(draft.accounts["claude"] == "theirs")
    #expect(AgentLaunches.launch(draft.launch, "claude").effort == "high")
    #expect(AgentLaunches.launch(draft.projectLaunch, "claude").model == "theirs")
    #expect(versions["accounts.claude"] == 2)
  }

  @Test func theRefusedWriteIsBasedOnTheNewVersionsOnceTheRecordArrives() throws {
    let first = try editedWorkspace(["versions": ["name": 1]])
    var read = WorkspaceDraft(editing: first)
    var draft = read
    var versions = first.versions
    draft.name = "Mine"
    var pending = PendingConflict()
    pending.refused(conflict(fields: "name", versions: #"{"name":2}"#), current: first.versions)
    #expect(pending.isWaiting)
    let moved = try editedWorkspace(["name": "Theirs", "versions": ["name": 2]])
    let edited = WorkspaceForm.follow(&draft, read: &read, versions: &versions, stored: moved)
    #expect(edited == ["name"])
    #expect(draft.name == "Theirs")
    pending.observe(current: moved.versions)
    #expect(!pending.isWaiting)
    draft.name = "Again"
    guard
      case .updateWorkspace(let update)? = WorkspaceForm.updateRequest(
        draft, read: read, workspace: "c1", versions: versions)
    else {
      Issue.record("no update")
      return
    }
    #expect(update.baseVersions == ["name": 2])
  }
}
