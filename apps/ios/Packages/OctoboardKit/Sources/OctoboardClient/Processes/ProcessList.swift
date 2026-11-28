import Foundation
import OctoboardProtocol

/// What the Processes panel lists and offers (`docs/product/processes-panel.md`), from the trees `list_processes`
/// answered with. Ported from the desktop UI's `process/ProcessesPanel.tsx` and `process/processes.ts`.
public enum ProcessList {
  /// One session's trees, oldest first.
  public struct SessionGroup: Equatable, Sendable {
    public var session: String
    public var trees: [ControlOutput.ProcessTree]
  }

  /// The panel's list: the session processes in one group per session, in the order of each group's oldest tree,
  /// then the project processes (the trees no session owns).
  public struct Sections: Equatable, Sendable {
    public var sessions: [SessionGroup]
    public var project: [ControlOutput.ProcessTree]

    public var isEmpty: Bool { sessions.isEmpty && project.isEmpty }
  }

  /// Whether the owner's list is known to be empty, which a swipe skips the panel for: read, whole (not filtered on one
  /// session), and with no tree left once those confirmed away are dropped. Not known while unread or failed.
  public static func isKnownEmpty(
    loaded: Bool, filtered: Bool, trees: [ControlOutput.ProcessTree], removed: Set<String>
  ) -> Bool {
    loaded && !filtered && trees.allSatisfy { removed.contains($0.id) }
  }

  /// The request for `owner`'s list: one session's trees, or a project's.
  public static func request(project: String?, session: String?) -> ControlInput.RequestBody {
    if let session { return .listProcesses(.init(sessionId: session)) }
    return .listProcesses(.init(projectId: project))
  }

  /// `trees` arranged for the panel. With a session filtered on, only that session's trees, in no group heading
  /// (one group) and no project processes.
  public static func sections(_ trees: [ControlOutput.ProcessTree], filter: String? = nil) -> Sections {
    let ordered = trees.sorted { $0.startedAt < $1.startedAt }
    var groups: [SessionGroup] = []
    var project: [ControlOutput.ProcessTree] = []
    for tree in ordered {
      guard let session = tree.sessionId else {
        project.append(tree)
        continue
      }
      if let filter, session != filter { continue }
      if let index = groups.firstIndex(where: { $0.session == session }) {
        groups[index].trees.append(tree)
      } else {
        groups.append(SessionGroup(session: session, trees: [tree]))
      }
    }
    return Sections(sessions: groups, project: filter == nil ? project : [])
  }

  /// Whether a tree's card offers Keep: only a project session's trees, since a console session keeps nothing and a
  /// project process already belongs to no session.
  public static func offersKeep(_ tree: ControlOutput.ProcessTree, inProjectPanel: Bool) -> Bool {
    inProjectPanel && tree.sessionId != nil && !tree.kept
  }

  /// The shared key of the sentence saying why `tree` cannot be kept, or nil when it can: the sentence of the refusal
  /// the daemon would answer with, or a plain one for a reason this build does not know.
  public static func unkeepableKey(_ tree: ControlOutput.ProcessTree) -> String? {
    guard !tree.keepable else { return nil }
    switch tree.unkeepableReason {
    case .agentConsole: return "daemon.process_shares_agent_console"
    case .agentCommandGroup: return "daemon.process_in_agent_command_group"
    default: return "processes.unkeepable"
    }
  }

  /// The shared key of the failure of a stop that left a process running, worded by why the first one was left.
  public static func notStoppedKey(_ left: ControlOutput.UnstoppedProcess) -> String {
    left.reason == .accessDenied ? "daemon.process_not_stopped.accessDenied" : "daemon.process_not_stopped"
  }

  /// The session the filter should hold after the sidebar's selection changed to `selected`: that session when it
  /// belongs to `project`, none otherwise.
  public static func filter(following selected: String?, project: String, sessions: [String: ControlOutput.Session])
    -> String?
  {
    guard let selected, let session = sessions[selected], session.projectId == project else { return nil }
    return selected
  }

  /// The sessions the filter offers: the project's sessions that are not archived, and an archived one only while it
  /// is the one filtered on.
  public static func filterChoices(
    project: String, sessions: [String: ControlOutput.Session], filter: String?
  ) -> [ControlOutput.Session] {
    sessions.values
      .filter { $0.projectId == project && ($0.status != .archived || $0.id == filter) }
      .sorted { $0.startedAt < $1.startedAt }
  }
}
