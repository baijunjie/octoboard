import Foundation
import OctoboardProtocol

/// Transferring a queued message to another session's queue ("Transferring a queued message to another session" in
/// `docs/product/composer-queue.md`), as the desktop window's `transferTargets` (`sessions/order.ts`) and
/// `transferQueued` (`composer/composerActions.ts`) decide it.
public enum QueueTransfer {
  /// Whether a message of `from` may go to `to` by level alone: a project session's to a session of the same project,
  /// a hub session's to a hub session of the same workspace. A level this build does not know goes nowhere. The
  /// daemon (`in_transfer_scope`) and the desktop window (`transferableBetween`) keep the same rule, and
  /// `apps/daemon/testdata/transfer_scope_cases.json` pins all three.
  public static func transferable(from: ControlOutput.Session, to: ControlOutput.Session) -> Bool {
    transferable(
      from: (from.kind, from.workspaceId, from.projectId), to: (to.kind, to.workspaceId, to.projectId))
  }

  /// `transferable(from:to:)` on a session's level, workspace and project alone.
  static func transferable(
    from: (kind: ControlOutput.SessionKind, workspace: String, project: String?),
    to: (kind: ControlOutput.SessionKind, workspace: String, project: String?)
  ) -> Bool {
    switch from.kind {
    case .hub: to.kind == .hub && from.workspace == to.workspace
    case .project:
      to.kind == .project && from.workspace == to.workspace && from.project != nil && from.project == to.project
    case .unrecognized: false
    }
  }

  /// The sessions a queued message of `session` can be transferred to: those of its level (`transferable`) other than
  /// itself, whose status is known and not archived (a queue takes one still starting or interrupted too), newest first.
  public static func targets(
    _ sessions: some Sequence<ControlOutput.Session>, from session: ControlOutput.Session
  ) -> [ControlOutput.Session] {
    sessions.filter { candidate in
      if case .unrecognized = candidate.status { return false }
      return candidate.id != session.id && candidate.status != .archived && transferable(from: session, to: candidate)
    }
    .sorted { $0.startedAt > $1.startedAt }
  }

  /// The refusals about the target's queue, whose alert names the target whatever session their params carry.
  static let targetCodes: Set<String> = ["limit_exceeded", "provider_unsupported"]

  /// The session a refused transfer's alert names: the target `to` for a refusal about it (its queue full, its agent
  /// not taking the message, or one whose params name it, such as it being unknown or archived), else the message's
  /// own session `from`.
  public static func alertSession(for error: DaemonError, from: String, to: String) -> String {
    targetCodes.contains(error.code) || error.params["session"] == to ? to : from
  }

  /// The name of the account `session` runs under, as the desktop's `sessionAccountName` gives it: the agent's default
  /// account (by the name it was given, else the default name `words` holds) for none, a stored account by its name,
  /// else the session's configuration directory; nil where none of those is known.
  @MainActor
  public static func accountName(
    of session: ControlOutput.Session, store: DeviceStore, _ words: RequestSentence.Words
  ) -> String? {
    guard let id = session.accountId else {
      return RequestSentence.accountName(nil, agent: session.agent, store: store, words)
    }
    return store.settings?.accounts.first { $0.id == id }?.name ?? session.configDir
  }

  /// The agent and the account `session` runs under as one phrase (`session.agentAccount`), the agent alone where the
  /// account is not known: what a list of sessions reads out beside the agent's mark.
  @MainActor
  public static func agentLabel(
    of session: ControlOutput.Session, store: DeviceStore, _ words: RequestSentence.Words
  ) -> String {
    let agent = store.provider(session.agent)?.label ?? session.agent
    guard let account = accountName(of: session, store: store, words) else { return agent }
    return words.shared("session.agentAccount", [words.isolate(agent), words.isolate(account)])
  }
}
