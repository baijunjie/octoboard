import Foundation
import OctoboardProtocol

// What the account usage panel lists and how it reads each account's quota: a port of the desktop UI's
// `quota/quotaListing.ts`, `quota/useAccountQuota.ts` and the listing rules of `quota/QuotaPanel.tsx`
// (`docs/product/account-quota-panel.md`). Nothing here names an agent: which agents and accounts exist comes from the
// daemon's snapshot.

/// One account in an agent's quota list; `account` is nil for the agent's default account.
public struct QuotaRow: Identifiable, Equatable, Sendable {
  public var agent: String
  public var account: ControlOutput.Account?
  /// The user turned the account off; it is listed only for the account the selected running session is on.
  public var disabled: Bool

  public var id: String { choice.key }
  public var choice: AccountChoice { AccountChoice(agent: agent, account: account?.id) }

  public init(agent: String, account: ControlOutput.Account?, disabled: Bool) {
    self.agent = agent
    self.account = account
    self.disabled = disabled
  }
}

/// One agent's tab: its listed accounts in the saved display order.
public struct QuotaAgentList: Identifiable, Equatable, Sendable {
  public var agent: String
  public var rows: [QuotaRow]

  public var id: String { agent }
}

/// What stands in the panel's place when no agent has a tab.
public enum QuotaEmptyState: Equatable, Sendable {
  /// An agent is waiting to be added.
  case addAgent
  /// Agents are added and installed, but every account of each is turned off.
  case noEnabledAccount
  /// Every agent has been determined unavailable.
  case noAgentAvailable
  /// Agents are added and one is installed, but none has a plan quota: nothing reports usage.
  case noReporting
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
  /// The account the selected running session is on.
  public struct InUse: Equatable, Sendable {
    public var agent: String
    public var account: String?

    public init(agent: String, account: String?) {
      self.agent = agent
      self.account = account
    }
  }

  /// The account `session` runs on while it has a process or is about to; nil for any other state.
  public static func inUse(_ session: ControlOutput.Session?) -> InUse? {
    guard let session, SessionStatuses.isLive(session.status) else { return nil }
    return InUse(agent: session.agent, account: session.accountId)
  }

  /// Whether the user turned the account off: the default account (`nil`) by its agent's flag, another by its own.
  static func isDisabled(_ context: LaunchContext, agent: String, account: ControlOutput.Account?) -> Bool {
    guard let account else { return context.disabledDefaults.contains(agent) }
    return account.disabled
  }

  /// Whether Octoboard reads a plan quota for the agent: its provider declares at least one quota window kind
  /// (`quota_windows.kinds`). One that declares none has no usage to show anywhere and no tab here, and its accounts
  /// are never waited on for a reading. A provider the daemon does not serve has none to withhold.
  public static func hasPlanQuota(_ providers: [ControlOutput.ProviderInfo], agent: String) -> Bool {
    providers.first { $0.id == agent }.map { !$0.quotaWindows.kinds.isEmpty } ?? true
  }

  /// The tabs: each agent that is added and installed and has a plan quota, in the order added, with its accounts in
  /// the saved order, not the ones turned off unless `inUse` is on one. An agent left with no row has no tab.
  public static func listed(_ context: LaunchContext, inUse: InUse?) -> [QuotaAgentList] {
    AgentRules.pickable(context).filter { hasPlanQuota(context.providers, agent: $0) }.compactMap { agent in
      let rows = AccountRules.ordered(agent, context.accounts, context.accountOrder).compactMap {
        account -> QuotaRow? in
        let disabled = isDisabled(context, agent: agent, account: account)
        guard !disabled || (inUse?.agent == agent && inUse?.account == account?.id) else { return nil }
        return QuotaRow(agent: agent, account: account, disabled: disabled)
      }
      return rows.isEmpty ? nil : QuotaAgentList(agent: agent, rows: rows)
    }
  }

  /// Why the panel has no tab, for a `listed` that is empty.
  public static func emptyState(_ context: LaunchContext) -> QuotaEmptyState {
    let hasQuota = { (agent: String) in hasPlanQuota(context.providers, agent: agent) }
    let served = AgentRules.served(context.providers)
    let added = AgentRules.listed(context.addedAgents, served).filter { served.contains($0) }
    // Every agent added has no plan quota and one of them is installed: "No agent added" and "No agent available" would
    // misstate it. With any added agent that has a quota, those states stay, as they say what is missing for it.
    if !added.isEmpty, !added.contains(where: hasQuota), AgentRules.noAgent(context) == nil { return .noReporting }
    return switch AgentRules.noAgent(context, counts: hasQuota) {
    case .add?: .addAgent
    case .install?: .noAgentAvailable
    case nil: .noEnabledAccount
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
