import Foundation
import OctoboardProtocol

/// What removing an account asks and refuses, ported from `RemoveAccountDialog.tsx`: the sessions that still run on its
/// directory, and what the host says of moving that directory to its trash.
public enum AccountRemoval {
  /// The live sessions of `account` as the store holds them now: a session that starts or ends while the dialog is open
  /// joins or leaves the list. They run on the directory, so the daemon refuses the removal with its directory moved
  /// while any is.
  @MainActor
  public static func running(of account: ControlOutput.Account, in store: DeviceStore) -> [ControlOutput.Session] {
    store.sessions.values.filter { session in
      session.agent == account.agent && SessionStatuses.isLive(session.status)
        && (session.accountId == account.id || session.configDir == account.configDir)
    }.sorted { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) }
  }

  /// Why the directory cannot be moved to the trash, as the cause alone.
  public enum Refusal: Equatable, Sendable {
    case protected
    case sharedAccount(agent: String, name: String)
    case sharedProject(name: String)
    case sharedDefaultAccount(agent: String)
    /// Shared with something of a kind of a newer daemon's, said without naming it.
    case sharedOther
    case unreadable
    case otherUnlooked
    case unlookable

    /// The suffix of the message that words it (`settings.accounts.removeTrashRefused.<suffix>`).
    public var key: String {
      switch self {
      case .protected: "protected"
      case .sharedAccount: "sharedAccount"
      case .sharedProject: "sharedProject"
      case .sharedDefaultAccount: "sharedDefaultAccount"
      case .sharedOther: "sharedOther"
      case .unreadable: "unreadable"
      case .otherUnlooked: "otherUnlooked"
      case .unlookable: "unlookable"
      }
    }
  }

  /// The refusal an inspection's outcome states, nil when the directory may go (or there is none to move, or the look
  /// did not answer in time: the removal judges it with the full time).
  public static func refusal(_ outcome: ControlOutput.AccountTrashOutcome?) -> Refusal? {
    switch outcome {
    case .protected?: return .protected
    case .shared(let shared)?:
      switch shared.kind {
      case .account: return .sharedAccount(agent: shared.agent ?? "", name: shared.name ?? "")
      case .project: return .sharedProject(name: shared.name ?? "")
      case .defaultAccount: return .sharedDefaultAccount(agent: shared.agent ?? "")
      default: return .sharedOther
      }
    case .unlookable(let unlookable)?:
      switch unlookable.cause {
      case .unreadable?: return .unreadable
      case .otherUnlooked?: return .otherUnlooked
      default: return .unlookable
      }
    default: return nil
    }
  }

  /// The refusals of a removal with its directory that the directory's own state may decide, which the inspection
  /// answers too: after one, it is asked again.
  public static let directoryRefusals: Set<String> = [
    "account_directory_shared", "account_directory_protected", "account_directory_trash_failed",
  ]

  /// Whether the inspection is asked again after the removal was refused with `error`: not for a login that did not
  /// end, which the inspection does not look at, so asking again would only repeat an answer it gave before.
  public static func asksAgain(_ error: DaemonError) -> Bool {
    directoryRefusals.contains(error.code)
      && !(error.code == "account_directory_trash_failed" && error.params["cause"] == "signing_in")
  }

  /// The word of the host's trash for an app message: its own, or the Recycle Bin of a Windows host.
  public static func hostWord(_ host: ControlOutput.HostInfo?) -> String {
    host?.trash == .recycleBin ? "recycleBin" : "trash"
  }
}
