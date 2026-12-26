import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func decoded<T: Decodable>(_ fields: ProtocolFixtures.Fields, as type: T.Type = T.self) throws -> T {
  try JSONDecoder().decode(T.self, from: Data(F.frame(fields).utf8))
}

private func formProject(_ fields: F.Fields = [:]) throws -> ControlOutput.Project {
  try decoded(F.project(id: "p1", workspace: "c1", name: "api", fields))
}

@Suite struct ProjectFormTests {
  @Test func aRepositoryRestsLongerThanADirectoryBeforeTheDaemonIsAsked() {
    #expect(ProjectForm.detectionDelay(.local) == .milliseconds(400))
    #expect(ProjectForm.detectionDelay(.git) == .milliseconds(800))
  }

  @Test func addingALocalProjectNeedsADirectory() {
    var draft = ProjectDraft()
    #expect(ProjectForm.errors(draft, read: nil).directoryRequired)
    draft.directory = "~/code/api"
    #expect(ProjectForm.errors(draft, read: nil).isEmpty)
  }

  @Test func aRepositoryUrlNeedsNoDirectoryAndAParentDirectoryNeedsNoName() {
    var draft = ProjectDraft(source: .git, remoteURL: "https://example.com/a.git")
    #expect(ProjectForm.errors(draft, read: nil).isEmpty)
    draft = ProjectDraft(source: .parent, directory: "~/code", name: String(repeating: "x", count: 500))
    #expect(ProjectForm.errors(draft, read: nil).isEmpty)
  }

  @Test func theLimitsOfNameAndDescriptionCountCharactersOfWhatChanged() {
    var draft = ProjectDraft(directory: "/a", name: String(repeating: "é", count: 101))
    #expect(ProjectForm.errors(draft, read: nil).name == .tooLong(limit: 100))
    draft.name = String(repeating: "é", count: 100)
    #expect(ProjectForm.errors(draft, read: nil).name == nil)
    draft.description = String(repeating: "d", count: 2_001)
    #expect(ProjectForm.errors(draft, read: nil).descriptionTooLong == 2_000)
  }

  @Test func anUnchangedLegacyValueStaysEditable() {
    let long = String(repeating: "n", count: 150)
    let read = ProjectDraft(directory: "/a", name: long)
    var draft = read
    draft.description = "fine"
    #expect(ProjectForm.errors(draft, read: read).isEmpty)
    draft.name = long + "!"
    #expect(ProjectForm.errors(draft, read: read).name == .tooLong(limit: 100))
  }

  @Test func editingNeedsANameAndAddingDoesNot() {
    var draft = ProjectDraft(directory: "/a")
    #expect(ProjectForm.errors(draft, read: nil).name == nil)
    let read = ProjectDraft(directory: "/a", name: "api")
    draft = read
    draft.name = "  "
    #expect(ProjectForm.errors(draft, read: read).name == .required)
  }

  @Test func theAddRequestLeavesOutWhatTheFormLeavesDefault() throws {
    var draft = ProjectDraft(directory: "~/code/api", tags: ["web"])
    draft.agent = .agent("claude")
    guard case .addProject(let add) = ProjectForm.addRequest(draft, workspace: "c1") else {
      Issue.record("not add")
      return
    }
    #expect(add.workspaceId == "c1")
    #expect(add.source == .local)
    #expect(add.path == "~/code/api")
    #expect(add.name == nil)
    #expect(add.defaultAgent == "claude")
    #expect(add.detectDefaultAgent == false)
    #expect(add.tags == ["web"])
    #expect(add.description == nil)
    #expect(add.remoteUrl == nil)
  }

  @Test func detectFromFilesIsTheOnlyChoiceThatDetectsAgain() {
    var draft = ProjectDraft(source: .parent, directory: "~/code")
    draft.changeSource(.parent)
    #expect(draft.agent == .detect)
    guard case .addProject(let add) = ProjectForm.addRequest(draft, workspace: "c1") else {
      Issue.record("not add")
      return
    }
    #expect(add.detectDefaultAgent == nil)
    #expect(add.defaultAgent == nil)
    #expect(add.name == nil)
    draft.changeSource(.local)
    #expect(draft.agent == .sameAsWorkspace)
  }

  @Test func aRepositoryAddsItsRemoteAndCloneDirectoryAndKeepsBothDirectoriesApart() {
    var draft = ProjectDraft(directory: "/local", cloneDirectory: "/clones")
    draft.changeSource(.git)
    draft.remoteURL = "git@example.com:o/repo.git"
    #expect(draft.path == "/clones")
    guard case .addProject(let add) = ProjectForm.addRequest(draft, workspace: "c1") else {
      Issue.record("not add")
      return
    }
    #expect(add.path == "/clones")
    #expect(add.remoteUrl == "git@example.com:o/repo.git")
    draft.changeSource(.local)
    #expect(draft.path == "/local")
  }

  @Test func theUpdateRequestCarriesOnlyWhatChangedAndItsVersions() throws {
    let stored = try formProject(["description": "old", "versions": ["name": 3, "description": 4, "tags": 5]])
    let read = ProjectDraft(editing: stored)
    var draft = read
    draft.name = "api2"
    draft.description = "  "
    draft.tags = ["a"]
    guard
      case .updateProject(let update)? = ProjectForm.updateRequest(
        draft, read: read, project: "p1", versions: stored.versions)
    else {
      Issue.record("no update")
      return
    }
    #expect(update.name == "api2")
    #expect(update.tags == ["a"])
    if case .null = update.description {} else { Issue.record("a blank description clears it with null") }
    #expect(update.defaultAgent.isAbsent)
    #expect(update.baseVersions == ["name": 3, "description": 4, "tags": 5])
  }

  @Test func clearingTheDefaultAgentIsAnExplicitNullAndNothingChangedSendsNothing() throws {
    let stored = try formProject(["default_agent": "claude", "versions": ["default_agent": 1]])
    let read = ProjectDraft(editing: stored)
    #expect(ProjectForm.updateRequest(read, read: read, project: "p1", versions: stored.versions) == nil)
    var draft = read
    draft.agent = .sameAsWorkspace
    guard
      case .updateProject(let update)? = ProjectForm.updateRequest(
        draft, read: read, project: "p1", versions: stored.versions)
    else {
      Issue.record("no update")
      return
    }
    if case .null = update.defaultAgent {} else { Issue.record("expected null") }
  }
}

@Suite struct ProjectHostPathTests {
  private let unix = HostPaths(home: "/home/dev", windows: false)
  private let windows = HostPaths(home: "C:\\Users\\dev", windows: true)

  @Test func theNameHintFollowsTheDirectoryOrTheRemote() {
    #expect(HostPath.projectNameDefault(source: .local, path: "~/code/api/", remoteURL: "", paths: unix) == "api")
    #expect(HostPath.projectNameDefault(source: .local, path: "/srv/a/../b/./c", remoteURL: "", paths: unix) == "c")
    #expect(HostPath.projectNameDefault(source: .local, path: "relative", remoteURL: "", paths: unix) == nil)
    #expect(HostPath.projectNameDefault(source: .local, path: "/", remoteURL: "", paths: unix) == "/")
    #expect(
      HostPath.projectNameDefault(source: .git, path: "", remoteURL: "git@host:o/site.git", paths: unix) == "site")
    #expect(HostPath.projectNameDefault(source: .git, path: "", remoteURL: "https://h/o/site/", paths: unix) == "site")
    #expect(HostPath.projectNameDefault(source: .parent, path: "~/code", remoteURL: "", paths: unix) == nil)
    #expect(HostPath.projectNameDefault(source: .local, path: "~/x", remoteURL: "", paths: HostPaths()) == nil)
  }

  @Test func windowsPathsAreSplitByTheirOwnRules() {
    #expect(HostPath.projectNameDefault(source: .local, path: "C:\\work\\api", remoteURL: "", paths: windows) == "api")
    #expect(HostPath.isAbsolute("\\\\server\\share\\dir", windows: true))
    #expect(!HostPath.isAbsolute("\\\\server", windows: true))
    #expect(!HostPath.isAbsolute("C:rel", windows: true))
    #expect(HostPath.parent("C:\\work\\api", windows: true) == "C:\\work")
    #expect(HostPath.parent("C:\\", windows: true) == nil)
  }

  @Test func theParentOfAUnixPathStopsAtTheRoot() {
    #expect(HostPath.parent("/a/b/", windows: false) == "/a")
    #expect(HostPath.parent("/a", windows: false) == "/")
    #expect(HostPath.parent("/", windows: false) == nil)
  }

  @Test func displayWritesTheHomeDirectoryAsATilde() {
    #expect(HostPath.display("/home/dev/code", paths: unix) == "~/code")
    #expect(HostPath.display("/home/dev", paths: unix) == "~")
    #expect(HostPath.display("/home/devx/code", paths: unix) == "/home/devx/code")
    #expect(HostPath.display("C:\\Users\\dev\\a", paths: windows) == "C:\\Users\\dev\\a")
  }
}
