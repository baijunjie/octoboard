import Foundation

/// What a `no_usable_account` passed over: an account, with its agent's label, its name and why, or a whole agent that
/// is not installed, which has no account to name. Ported from the desktop UI's `errors/unusableAccounts.ts`.
public struct UnusableAccount: Equatable, Sendable {
  /// The `cause` of an entry: one this build does not know, or none, is `other`, an account that cannot be used.
  public enum Cause: String, Sendable {
    case disabled
    case notSignedIn = "not_signed_in"
    case quotaExhausted = "quota_exhausted"
    case sharingInProgress = "sharing_in_progress"
    case notInstalled = "agent_not_installed"
    case other

    /// The shared message saying the cause of an entry, of `{agent}` and, but for `notInstalled`, `{account}`.
    public var phraseKey: String {
      switch self {
      case .disabled: "error.unusableAccount.disabled"
      case .notSignedIn: "error.unusableAccount.notSignedIn"
      case .quotaExhausted: "error.unusableAccount.quotaExhausted"
      case .sharingInProgress: "error.unusableAccount.sharingInProgress"
      case .notInstalled: "error.unusableAccount.notInstalled"
      case .other: "error.unusableAccount.other"
      }
    }
  }

  public var agent: String
  /// Nil only for `notInstalled`.
  public var account: String?
  public var cause: Cause

  public init(agent: String, account: String?, cause: Cause) {
    self.agent = agent
    self.account = account
    self.cause = cause
  }

  /// The entries of a refusal's `accounts` param, in the order the daemon tried them; nil where it is not a list that
  /// names the agent of each, and the account of each but an agent not installed, which leaves the refusal to the daemon's own text.
  public static func list(_ param: String?) -> [UnusableAccount]? {
    guard let data = param?.data(using: .utf8),
      let entries = try? JSONSerialization.jsonObject(with: data) as? [Any], !entries.isEmpty
    else { return nil }
    var accounts: [UnusableAccount] = []
    for entry in entries {
      guard let entry = entry as? [String: Any], let agent = entry["agent"] as? String, !agent.isEmpty else {
        return nil
      }
      let cause = (entry["cause"] as? String).flatMap(Cause.init(rawValue:)) ?? .other
      let account = cause == .notInstalled ? nil : entry["account"] as? String
      guard cause == .notInstalled || account?.isEmpty == false else { return nil }
      accounts.append(UnusableAccount(agent: agent, account: account, cause: cause))
    }
    return accounts
  }
}
