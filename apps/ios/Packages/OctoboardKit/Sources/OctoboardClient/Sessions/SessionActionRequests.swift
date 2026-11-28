import Foundation
import OctoboardProtocol

/// A request a session's action sends, with the shared string (the desktop window's `*FailedTitle`) that titles its
/// refusal, so a request's wording and its error mapping live together and are tested without a view.
public struct SessionRequest: Equatable, Sendable {
  public var body: ControlInput.RequestBody
  /// The key, in the shared strings, of what a refusal of this request is titled.
  public var failureTitleKey: String

  public init(body: ControlInput.RequestBody, failureTitleKey: String) {
    self.body = body
    self.failureTitleKey = failureTitleKey
  }
}

/// The requests of the actions of an existing session ("Session rows" in `docs/product/sidebar-session-rows.md`).
public enum SessionActionRequests {
  public static func pin(_ session: ControlOutput.Session, _ pinned: Bool) -> SessionRequest {
    SessionRequest(
      body: .setSessionPinned(.init(session: session.id, pinned: pinned)),
      failureTitleKey: pinned ? "sidebar.session.pinFailedTitle" : "sidebar.session.unpinFailedTitle")
  }

  public static func lock(_ session: ControlOutput.Session, _ locked: Bool) -> SessionRequest {
    SessionRequest(
      body: .setSessionLocked(.init(session: session.id, locked: locked)),
      failureTitleKey: locked ? "sidebar.session.lockFailedTitle" : "sidebar.session.unlockFailedTitle")
  }

  public static func bind(_ session: ControlOutput.Session, to owner: ControlOutput.Session) -> SessionRequest {
    SessionRequest(
      body: .bindSession(.init(session: session.id, owner: owner.id)),
      failureTitleKey: "sidebar.session.bindFailedTitle")
  }

  public static func unbind(_ session: ControlOutput.Session) -> SessionRequest {
    SessionRequest(
      body: .releaseSession(.init(session: session.id)), failureTitleKey: "dialog.unbindSession.error")
  }

  /// Resuming an interrupted session, or reopening an archived one: the same request, titled by which it was.
  public static func resume(_ session: ControlOutput.Session) -> SessionRequest {
    SessionRequest(
      body: .resumeSession(.init(session: session.id)),
      failureTitleKey: session.status == .archived
        ? "sidebar.session.reopenFailedTitle" : "sidebar.session.resumeFailedTitle")
  }

  /// The rename a title asks for, or nil while the title has no text, which the form refuses.
  public static func rename(_ session: ControlOutput.Session, title: String) -> SessionRequest? {
    guard RenameForm.accepts(title) else { return nil }
    return SessionRequest(
      body: .renameSession(.init(session: session.id, title: title)),
      failureTitleKey: "dialog.rename.failedTitle")
  }

  /// Archiving `session`, with the choices its confirmation made over the branches, worktrees and processes.
  public static func archive(
    _ session: ControlOutput.Session, cleanup: BranchCleanup = BranchCleanup(items: []),
    processes: ProcessStopping = ProcessStopping(trees: [], isConsoleSession: { _ in false })
  ) -> SessionRequest {
    let choices = cleanup.choices
    return SessionRequest(
      body: .archiveSession(
        .init(
          session: session.id, forceRemove: choices.forceRemove, keep: choices.keep,
          keepProcessIds: processes.keptIDs.isEmpty ? nil : processes.keptIDs)),
      failureTitleKey: "dialog.archiveSession.failedTitle")
  }

  /// Deleting a session that has never been used, which the daemon checks atomically before it deletes.
  public static func deleteUnused(_ session: ControlOutput.Session) -> SessionRequest {
    SessionRequest(
      body: .deleteSession(.init(session: session.id, onlyIfUnused: true)),
      failureTitleKey: "dialog.deleteSession.failedTitle")
  }

  /// Deleting a session after its confirmation, with whether the agent's own records go to the Trash too.
  public static func delete(
    _ session: ControlOutput.Session, trashRecords: Bool, cleanup: BranchCleanup = BranchCleanup(items: [])
  ) -> SessionRequest {
    let choices = cleanup.choices
    return SessionRequest(
      body: .deleteSession(
        .init(
          session: session.id, trashAgentRecords: trashRecords, forceRemove: choices.forceRemove, keep: choices.keep)),
      failureTitleKey: "dialog.deleteSession.failedTitle")
  }

  /// Deleting every archived session in an archive's scope.
  public static func deleteArchived(
    scope: ArchiveScope, trashRecords: Bool, cleanup: BranchCleanup = BranchCleanup(items: [])
  ) -> SessionRequest {
    let choices = cleanup.choices
    return SessionRequest(
      body: .deleteArchivedSessions(
        .init(
          console: scope.console, project: scope.project, consoleSession: scope.consoleSession,
          trashAgentRecords: trashRecords, forceRemove: choices.forceRemove, keep: choices.keep)),
      failureTitleKey: "dialog.deleteArchived.failedTitle")
  }

  /// The inspection an archive or deletion asks first: the bound branches and worktrees of `sessions`, and for an
  /// archive the process trees it would stop.
  public static func inspectBranches(_ sessions: [String], withProcesses: Bool) -> ControlInput.RequestBody {
    .inspectSessionBranches(.init(sessions: sessions, processes: withProcesses ? true : nil))
  }

  public static func inspectRecords(_ sessions: [String]) -> ControlInput.RequestBody {
    .inspectSessionRecords(.init(sessions: sessions))
  }

  public static func readHistory(_ session: String) -> ControlInput.RequestBody {
    .readSessionHistory(.init(session: session))
  }
}

/// The title form of a session's rename.
public enum RenameForm {
  /// A title needs some text besides white space ("Title is required" otherwise).
  public static func accepts(_ title: String) -> Bool {
    !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
}
