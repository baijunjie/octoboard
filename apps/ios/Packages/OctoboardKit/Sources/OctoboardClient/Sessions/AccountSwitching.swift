import Foundation
import OctoboardProtocol

/// Switching a session to another account of its agent (see `docs/product/switching-session-accounts.md`): a port of
/// the desktop UI's `accounts/switchEntries.ts` and `dialogs/accountSwitchBatch.ts`.
public enum AccountSwitching {
  /// One account a session can be moved to or is on.
  public struct Entry: Identifiable, Equatable, Sendable {
    public var account: String?
    public var name: String
    public var current: Bool
    /// The window the account has used up, shown beside it; the entry can still be chosen.
    public var exhaustedBy: ControlOutput.QuotaWindow?
    public var quota: ControlOutput.AccountQuota?
    public var changingSharing: Bool
    public var signedOut: Bool
    public var disabled: Bool
    public var id: String { account ?? "" }
  }

  /// Why an entry cannot be chosen, other than its being turned off or the session's own account.
  public enum Block: Equatable, Sendable {
    case signedOut
    case switching
    case sharingChange
    case ownSharingChange
  }

  /// The accounts of the session's own agent in the saved order, the one the session is on marked current. A switch
  /// stays within one agent. Turned-off accounts other than the session's own are left out, and so is one in `keeping`
  /// (an account a request already names, which is listed so that it can say it is turned off).
  public static func entries(
    session: ControlOutput.Session, context: LaunchContext, defaultName: String, keeping: [String?] = []
  ) -> [Entry] {
    let groups = context.groups(defaultName: defaultName)
    let current = session.accountId
    return (groups.first { $0.agent == session.agent }?.entries ?? []).filter {
      !$0.disabled || $0.account == current || keeping.contains($0.account)
    }
    .map {
      Entry(
        account: $0.account, name: $0.name, current: $0.account == current, exhaustedBy: $0.exhaustedBy,
        quota: $0.quota, changingSharing: $0.changingSharing, signedOut: $0.signedOut, disabled: $0.disabled)
    }
  }

  /// Why `entry` cannot be chosen, nil when nothing else keeps it. The current entry is never blocked.
  public static func block(_ entry: Entry, switching: Bool, ownChanging: Bool) -> Block? {
    if entry.current { return nil }
    if entry.signedOut { return .signedOut }
    if switching { return .switching }
    if entry.changingSharing { return .sharingChange }
    if ownChanging { return .ownSharingChange }
    return nil
  }

  /// Whether a switch to `account` still applies to `session`: not an archived one, nor one with a status this build
  /// does not know, nor one already on the account.
  public static func canSwitch(_ session: ControlOutput.Session, to account: String?) -> Bool {
    if case .unrecognized = session.status { return false }
    return session.status != .archived && session.accountId != account
  }

  /// The session with everything bound under it, itself first.
  public static func withDescendants(
    _ sessions: [String: ControlOutput.Session], of root: ControlOutput.Session
  ) -> [ControlOutput.Session] {
    var result = [root]
    var seen: Set<String> = [root.id]
    var index = 0
    while index < result.count {
      let owner = result[index].id
      for child in sessions.values.sorted(by: { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) })
      where child.boundTo == owner && seen.insert(child.id).inserted {
        result.append(child)
      }
      index += 1
    }
    return result
  }

  public enum Scope: Sendable { case session, workspace }

  /// The sessions a switch to `account` applies to: the session with its descendants, or every session of its agent in
  /// its workspace. A session an account switch already holds is left out: it is on its way.
  public static func targets(
    session: ControlOutput.Session, account: String?, scope: Scope, sessions: [String: ControlOutput.Session]
  ) -> [ControlOutput.Session] {
    let eligible: (ControlOutput.Session) -> Bool = {
      $0.workspaceId == session.workspaceId && $0.agent == session.agent && canSwitch($0, to: account)
        && $0.switchingAccount != true
    }
    switch scope {
    case .workspace: return sessions.values.filter(eligible).sorted { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) }
    case .session: return withDescendants(sessions, of: sessions[session.id] ?? session).filter(eligible)
    }
  }

  /// What refuses a switch onto an entry before anything is sent, which Confirm words in an alert.
  public enum Refusal: Equatable, Sendable {
    case disabled, signedOut
  }

  public static func refusal(_ entry: Entry) -> Refusal? {
    if entry.disabled { return .disabled }
    if entry.signedOut { return .signedOut }
    return nil
  }

  /// The shared string a batch's failure list gives as the reason of a switch the daemon refused with `error`, where its
  /// own message would not say it in the batch's terms; nil for any other failure, which is worded as it is elsewhere
  /// (`dialogs/accountSwitchFailureAlert.tsx` in the desktop window).
  public static func failureReasonKey(_ error: RequestError) -> String? {
    guard case .daemon(let refusal) = error else { return nil }
    switch refusal.code {
    case "switch_did_not_come_up": return "dialog.switchAccount.relaunchReason"
    case "session_did_not_stop": return "dialog.switchAccount.stopReason"
    default: return nil
    }
  }

  /// How many switches of a batch run at once; the rest wait their turn.
  public static let concurrency = 4

  /// A session whose switch failed, and why.
  public struct Failure: Equatable, Sendable {
    public var session: String
    public var title: String
    public var error: RequestError

    public init(session: String, title: String, error: RequestError) {
      self.session = session
      self.title = title
      self.error = error
    }
  }

  /// Switches the sessions in `ids` with `switchOne`, at most `concurrency` at a time; a session that is gone or
  /// already on the account by its turn is skipped, and a failure does not stop the others. `held` is told each
  /// session's place in the batch: held (true) for all of them at the start, released once its own turn is over, so
  /// that a session waiting its turn shows as switching. Returns how many switched and the failures, in session order.
  public static func runBatch(
    ids: [String], title: @escaping @Sendable (String) async -> String?,
    skip: @escaping @Sendable (String) async -> Bool,
    held: @escaping @Sendable (_ session: String, _ held: Bool) async -> Void = { _, _ in },
    switchOne: @escaping @Sendable (String) async throws(RequestError) -> Void
  ) async -> (switched: Int, failures: [Failure]) {
    let unique = ids.enumerated().filter { ids.firstIndex(of: $0.element) == $0.offset }.map(\.element)
    for id in unique { await held(id, true) }
    return await withTaskGroup(of: (Int, Failure?, Bool).self) { group in
      var next = 0
      var outcomes: [(Int, Failure?, Bool)] = []
      func start() {
        guard next < unique.count else { return }
        let index = next
        let id = unique[next]
        next += 1
        group.addTask {
          if await skip(id) {
            await held(id, false)
            return (index, nil, false)
          }
          do {
            try await switchOne(id)
            await held(id, false)
            return (index, nil, true)
          } catch {
            await held(id, false)
            return (
              index,
              Failure(session: id, title: await title(id) ?? id, error: error as? RequestError ?? .connectionLost),
              false
            )
          }
        }
      }
      for _ in 0..<min(concurrency, unique.count) { start() }
      while let outcome = await group.next() {
        outcomes.append(outcome)
        start()
      }
      let sorted = outcomes.sorted { $0.0 < $1.0 }
      return (sorted.filter(\.2).count, sorted.compactMap(\.1))
    }
  }
}

/// A handoff that failed once the receiving session was running and the work had moved is done, whatever the rest of it
/// could not do.
public enum HandoffRules {
  /// The receiving session of a handoff that failed after the work had moved; nil for any other failure.
  public static func afterMoveReceiving(_ error: RequestError) -> String? {
    guard case .daemon(let failure) = error,
      failure.code == "handoff_archive_failed" || failure.code == "handoff_move_failed",
      let receiving = failure.params["receiving_session"], !receiving.isEmpty
    else { return nil }
    return receiving
  }

  /// What moves to the receiving session along with the original's place, from what the store knows.
  public struct Moves: Equatable, Sendable {
    public var owned: Int
    public var ownerTitle: String?
  }

  @MainActor
  public static func moves(of session: ControlOutput.Session, store: DeviceStore) -> Moves {
    Moves(
      owned: store.sessions.values.filter { $0.boundTo == session.id }.count,
      ownerTitle: session.boundTo.flatMap { store.sessions[$0] }.map(sessionDisplayTitle))
  }

  /// The number of distinct branches an inspection found the session responsible for.
  public static func branchCount(_ items: [ControlOutput.SessionBranchItem]) -> Int {
    Set(items.compactMap(\.branch)).count
  }
}
