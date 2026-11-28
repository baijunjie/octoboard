import Foundation
import OctoboardProtocol

/// One account in an agent's quota list; `account` is nil for the agent's default account.
public struct QuotaRow: Identifiable, Equatable, Sendable {
  public var agent: String
  public var account: ControlOutput.Account?
  /// The user turned the account off for new sessions.
  public var disabled: Bool

  public var id: String { choice.key }
  public var choice: AccountChoice { AccountChoice(agent: agent, account: account?.id) }

  public init(agent: String, account: ControlOutput.Account?, disabled: Bool) {
    self.agent = agent
    self.account = account
    self.disabled = disabled
  }
}

/// One configured agent and its accounts in the saved display order.
public struct QuotaAgentList: Identifiable, Equatable, Sendable {
  public var agent: String
  public var rows: [QuotaRow]

  public var id: String { agent }
}

/// What is known of an account's quota: its reading, `loading` for an account whose first reading has not landed, or
/// `none` for one with nothing to wait for.
public enum QuotaReading: Equatable, Sendable {
  case loading
  case none
  case read(ControlOutput.AccountQuota)

  public var quota: ControlOutput.AccountQuota? {
    if case .read(let quota) = self { quota } else { nil }
  }
}

public enum QuotaListing {
  /// Whether Octoboard reads a plan quota for the agent: its provider declares at least one quota window kind
  /// (`quota_windows.kinds`). One that declares none has no usage to show, and its accounts
  /// are never waited on for a reading. A provider the daemon does not serve has none to withhold.
  public static func hasPlanQuota(_ providers: [ControlOutput.ProviderInfo], agent: String) -> Bool {
    providers.first { $0.id == agent }.map { !$0.quotaWindows.kinds.isEmpty } ?? true
  }

  /// Lists configured agents independently of availability and quota so every account can be managed.
  public static func listed(_ context: LaunchContext) -> [QuotaAgentList] {
    AgentList.listed(added: context.addedAgents, providers: context.providers).map { agent in
      let rows = AccountRules.ordered(agent, context.accounts, context.accountOrder).map { account in
        QuotaRow(
          agent: agent, account: account, disabled: account?.disabled ?? context.disabledDefaults.contains(agent))
      }
      return QuotaAgentList(agent: agent, rows: rows)
    }
  }

  /// What a session's read-only usage lists: `listed` without the accounts the user turned off, by the desktop panel's
  /// rule (`listedQuotaAccounts` in `quota/quotaListing.ts`). The one exception is the account `session` itself is still
  /// running on; another session running on a turned-off account keeps nothing here. An agent left with no account is
  /// dropped.
  public static func listedUsage(_ context: LaunchContext, session: ControlOutput.Session?) -> [QuotaAgentList] {
    let inUse: AccountChoice? = session.flatMap {
      SessionStatuses.isLive($0.status) ? AccountChoice(agent: $0.agent, account: $0.accountId) : nil
    }
    return listed(context).compactMap { group in
      let rows = group.rows.filter { !$0.disabled || $0.choice == inUse }
      return rows.isEmpty ? nil : QuotaAgentList(agent: group.agent, rows: rows)
    }
  }

  /// The name the panel shows the account by: its own, else the name the user gave the agent's default account, else
  /// `fallback`, the default account's standard name.
  public static func name(of row: QuotaRow, context: LaunchContext, fallback: String) -> String {
    if let account = row.account { return account.name }
    let given = context.defaultNames[row.agent]?.trimmingCharacters(in: .whitespacesAndNewlines)
    return given.flatMap { $0.isEmpty ? nil : $0 } ?? fallback
  }

  /// The reading of `row`. The daemon adds an entry only once a probe has finished, so an account with none is waiting
  /// for its first reading when its agent is available, and has nothing to wait for when the agent is missing or not
  /// yet determined, or when the account is turned off and no session runs on it: the daemon reads no quota for that.
  public static func reading(of row: QuotaRow, context: LaunchContext, sessions: [ControlOutput.Session])
    -> QuotaReading
  {
    let quota = context.quotas.first { $0.agent == row.agent && $0.account == row.account?.id }
    guard hasPlanQuota(context.providers, agent: row.agent) else { return signInReading(quota) }
    if let quota { return .read(quota) }
    let available = context.availability[row.agent] == .available
    let live = sessions.contains {
      $0.agent == row.agent && $0.accountId == row.account?.id && SessionStatuses.isLive($0.status)
    }
    return available && (!row.disabled || live) ? .loading : .none
  }

  /// The reading of an account whose provider declares no plan quota: only what its sign-in reading says, never waited
  /// for. The entry when the account reads as signed out or signed in with an email, `none` otherwise: an entry that
  /// says neither, or that failed for another reason, knows nothing of the sign-in.
  public static func signInReading(_ quota: ControlOutput.AccountQuota?) -> QuotaReading {
    guard let quota, QuotaRules.isSignedOut(quota) || (quota.unavailable == nil && quota.email != nil) else {
      return .none
    }
    return .read(quota)
  }
}
