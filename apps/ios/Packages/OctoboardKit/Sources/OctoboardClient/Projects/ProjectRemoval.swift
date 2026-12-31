import Foundation
import OctoboardProtocol

/// What removing a project asks and sends, ported from the UI's `DeleteProjectDialog`: the sessions it ends, whether
/// the folder goes to the Trash with it, and the worktrees and branches the daemon says go along with the folder.
public struct ProjectRemovalPlan: Equatable, Sendable {
  public var project: String
  public var expectedPath: String?
  /// The project's sessions that run, which the removal stops.
  public var running: [ControlOutput.Session]
  /// Also move the project folder to the host's trash.
  public var trashFolder = false
  /// What the last inspection found would go along with the folder (worktrees outside it, branches of the project's
  /// sessions), empty until asked or when nothing does.
  public var along: [ControlOutput.SessionBranchItem] = []
  /// The token the last inspection answered with, which the removal sends back so a refusal decided by a path that
  /// could not be resolved is repeated rather than decided again.
  public var inspection: String?
  /// Also delete the memory of the project's place, which the dialog offers only while the memory setting is on, the
  /// place's memory has entries and no other project is at the place.
  public var deleteMemory = false

  public init(project: String, running: [ControlOutput.Session]) {
    self.project = project
    self.running = running
  }

  /// The live sessions of `project` as the store holds them now: one that starts or stops while the dialog is open
  /// joins or leaves the list.
  @MainActor
  public init(project: String, store: DeviceStore) {
    self.init(
      project: project,
      running: store.sessions.values.filter { $0.projectId == project && SessionStatuses.isLive($0.status) }
        .sorted { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) })
  }

  public var inspectRequest: ControlInput.RequestBody {
    .inspectProjectRemoval(.init(project: project))
  }

  /// Takes an inspection's answer.
  public mutating func apply(_ inspected: ControlOutput.Event.ProjectRemovalInspected) {
    along = inspected.items
    inspection = inspected.inspection
  }

  /// The `delete_project` request. Sessions are stopped only when some run; nothing is forced.
  public func request() -> ControlInput.RequestBody {
    .deleteProject(
      .init(
        project: project, expectedPath: expectedPath, stopSessions: running.isEmpty ? nil : true,
        trashDirectory: trashFolder,
        inspection: trashFolder ? inspection : nil, deleteMemory: deleteMemory ? true : nil))
  }

  /// Whether another project, of any workspace, is at the same place as `project`, which then keeps the place's memory.
  public static func sharesPlace(_ project: ControlOutput.Project, among projects: [String: ControlOutput.Project])
    -> Bool
  {
    projects.values.contains { $0.id != project.id && $0.hostId == project.hostId && $0.path == project.path }
  }

  /// The refusals of a removal with its folder, which the inspection answers with too: a retry is asked again.
  public static let folderRefusals: Set<String> = [
    "project_directory_protected", "project_directory_shared", "project_directory_trash_failed",
  ]
}
