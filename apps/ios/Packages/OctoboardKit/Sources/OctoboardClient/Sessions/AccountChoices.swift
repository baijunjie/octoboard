import Foundation
import OctoboardProtocol

// The accounts a dialog that starts a session offers, and the rules that settle which one it opens on: a port of the
// desktop UI's `accounts/choiceEntries.ts`, `accountOrder.ts`, `accountInheritance.ts`, `accountRanking.ts` and
// `openingChoice.ts` (see `docs/product/opening-sessions.md`, "Which account a session uses"). Nothing here names an
// agent: which agents and accounts exist, and how their quota is read, comes from the daemon's snapshot.

/// An account of one agent as a picker settles it; `nil` is the agent's default account, the state of pinning nothing.
public struct AccountChoice: Hashable, Sendable {
  public var agent: String
  public var account: String?

  public init(agent: String, account: String?) {
    self.agent = agent
    self.account = account
  }

  /// What names a choice among every agent's accounts.
  public var key: String { "\(agent):\(account ?? "")" }
}

/// One account in a picker, with what keeps it from being chosen.
public struct ChoiceEntry: Identifiable, Equatable, Sendable {
  public var agent: String
  public var account: String?
  public var name: String
  /// What the daemon last read of the account's quota, if it has.
  public var quota: ControlOutput.AccountQuota?
  /// The window that keeps the account from running a session right now (`QuotaRules.exhaustedWindow`).
  public var exhaustedBy: ControlOutput.QuotaWindow?
  /// A change of the account's sharing of the default configuration runs; the daemon refuses a session on it.
  public var changingSharing: Bool
  /// The last reading found the account not logged in; the daemon refuses a session on it.
  public var signedOut: Bool
  /// The user turned the account off for new sessions; the daemon refuses one on it.
  public var disabled: Bool

  public var id: String { key }
  public var key: String { AccountChoice(agent: agent, account: account).key }
  public var choice: AccountChoice { AccountChoice(agent: agent, account: account) }

  /// Whether a session prefers the account: not used up, no sharing change running, logged in and turned on.
  public var isUsable: Bool { exhaustedBy == nil && !changingSharing && !signedOut && !disabled }

  /// Whether the used-up quota alone keeps the account from being usable, so a new session may still open on it.
  public var isOnlyUsedUp: Bool { exhaustedBy != nil && !changingSharing && !signedOut && !disabled }
}

/// One agent's entries in the saved account order. `selectable` is false only once the agent is determined to be
/// missing or is not added.
public struct ChoiceGroup: Equatable, Sendable {
  public var agent: String
  public var selectable: Bool
  public var entries: [ChoiceEntry]

  public init(agent: String, selectable: Bool, entries: [ChoiceEntry]) {
    self.agent = agent
    self.selectable = selectable
    self.entries = entries
  }
}

/// What the account rules read of the daemon's state, and the time the quota is judged at.
public struct LaunchContext: Sendable {
  public var providers: [ControlOutput.ProviderInfo]
  public var accounts: [ControlOutput.Account]
  public var accountOrder: [String: [String?]]
  /// The agents the user added; nil while the daemon has not decided the list.
  public var addedAgents: [String]?
  public var availability: [String: ControlOutput.Availability]
  public var quotas: [ControlOutput.AccountQuota]
  public var sharing: [String: ControlOutput.AccountSharing]
  /// The agents whose default account the user turned off.
  public var disabledDefaults: [String]
  /// The names the user gave the agents' default accounts.
  public var defaultNames: [String: String]
  public var autoSelect: Bool
  /// Milliseconds since the epoch.
  public var now: Int

  public init(
    providers: [ControlOutput.ProviderInfo] = [], accounts: [ControlOutput.Account] = [],
    accountOrder: [String: [String?]] = [:], addedAgents: [String]? = nil,
    availability: [String: ControlOutput.Availability] = [:], quotas: [ControlOutput.AccountQuota] = [],
    sharing: [String: ControlOutput.AccountSharing] = [:], disabledDefaults: [String] = [],
    defaultNames: [String: String] = [:], autoSelect: Bool = false, now: Int = 0
  ) {
    self.providers = providers
    self.accounts = accounts
    self.accountOrder = accountOrder
    self.addedAgents = addedAgents
    self.availability = availability
    self.quotas = quotas
    self.sharing = sharing
    self.disabledDefaults = disabledDefaults
    self.defaultNames = defaultNames
    self.autoSelect = autoSelect
    self.now = now
  }

  /// Every agent's group, built from the stored accounts. `defaultName` is the default account's name in the current
  /// language, used where the user gave none.
  public func groups(defaultName: String) -> [ChoiceGroup] {
    AgentRules.served(providers).map { agent in
      let name = defaultNames[agent].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap {
        $0.isEmpty ? nil : $0
      }
      return ChoiceGroup(
        agent: agent, selectable: AgentRules.isPickable(self, agent),
        entries: AccountRules.ordered(agent, accounts, accountOrder).map { account in
          let id = account?.id
          let quota = quotas.first { $0.agent == agent && $0.account == id }
          return ChoiceEntry(
            agent: agent, account: id, name: account?.name ?? name ?? defaultName, quota: quota,
            exhaustedBy: QuotaRules.exhaustedWindow(quota, now: now),
            changingSharing: id.map { sharing[$0]?.progress != nil } ?? false,
            signedOut: QuotaRules.isSignedOut(quota),
            disabled: id == nil ? disabledDefaults.contains(agent) : (account?.disabled ?? false))
        })
    }
  }
}

/// How a reading of an account's quota keeps it from running a session.
public enum QuotaRules {
  /// The quota codes that say the account is not logged in yet, rather than that reading it failed.
  private static let signedOutCodes: Set<String> = ["quota_not_signed_in", "quota_config_dir_missing"]

  /// Whether the reading says the agent is not logged in there, which keeps a session off the account.
  public static func isSignedOut(_ quota: ControlOutput.AccountQuota?) -> Bool {
    quota?.unavailable.map { signedOutCodes.contains($0.code) } ?? false
  }

  /// Whether a window of this kind can keep an account from being used: a session, weekly or credit window. A
  /// model-specific weekly limit never does, nor a kind this build does not know.
  private static func exhausts(_ kind: ControlOutput.QuotaWindowKind) -> Bool {
    switch kind {
    case .session, .weekly, .creditPeriod: true
    default: false
    }
  }

  /// The window that keeps the account from running a session right now: a session, weekly or credit window used to
  /// 100% or more whose reset is not in the past. Of several, the one that resets last (one with no reset after every
  /// other), since that is when the account is usable again.
  public static func exhaustedWindow(_ quota: ControlOutput.AccountQuota?, now: Int) -> ControlOutput.QuotaWindow? {
    var blocking: ControlOutput.QuotaWindow?
    for window in quota?.windows ?? [] {
      guard exhausts(window.kind), window.usedPercent >= 100 else { continue }
      if let resets = window.resetsAt, resets <= now { continue }
      if let held = blocking {
        guard let heldResets = held.resetsAt, window.resetsAt == nil || window.resetsAt! > heldResets else { continue }
      }
      blocking = window
    }
    return blocking
  }

  /// How long a credit pool's current period is, by the minutes the agent reports for it.
  enum CreditPeriod { case weekly, monthly }

  static func creditPeriod(_ window: ControlOutput.QuotaWindow) -> CreditPeriod? {
    let days = Double(window.windowMinutes ?? 0) / (24 * 60)
    if days >= 6 && days <= 8 { return .weekly }
    if days >= 28 && days <= 31 { return .monthly }
    return nil
  }

  /// The share of the account's primary window that is left, 0 to 1, for a compact usage bar: the short window first,
  /// then the weekly one, then a credit pool. Nil without a usable reading.
  public static func remainingShare(_ quota: ControlOutput.AccountQuota?, now: Int) -> Double? {
    guard let quota, quota.unavailable == nil else { return nil }
    let windows = quota.windows
    guard
      let window = windows.first(where: { $0.kind == .session }) ?? windows.first(where: { $0.kind == .weekly })
        ?? windows.first(where: { $0.kind == .creditPeriod })
    else { return nil }
    if let resets = window.resetsAt, resets <= now { return 1 }
    return min(1, max(0, (100 - window.usedPercent) / 100))
  }

  /// The time left until `resetsAt` as the minutes, hours and days a countdown shows, rounded up to the minute.
  public static func countdown(until resetsAt: Int, now: Int) -> (days: Int, hours: Int, minutes: Int) {
    let minutes = max(1, Int((Double(resetsAt - now) / 60_000).rounded(.up)))
    return (minutes / 1_440, (minutes % 1_440) / 60, minutes % 60)
  }
}

/// The rules that order accounts and settle which one a new session opens on.
public enum AccountRules {
  /// The agent's accounts in the saved display order, including its default account (`nil`). Unknown and repeated
  /// references are ignored; accounts added since the order was saved follow in their stored order.
  public static func ordered(
    _ agent: String, _ accounts: [ControlOutput.Account], _ order: [String: [String?]]
  ) -> [ControlOutput.Account?] {
    let owned = accounts.filter { $0.agent == agent }
    var seen = Set<String?>()
    var result: [ControlOutput.Account?] = []
    for id in (order[agent] ?? []) + [nil] + owned.map({ Optional($0.id) }) {
      guard !seen.contains(id) else { continue }
      if let id {
        guard let account = owned.first(where: { $0.id == id }) else { continue }
        result.append(account)
      } else {
        result.append(nil)
      }
      seen.insert(id)
    }
    return result
  }

  /// The account `id` names for `agent`, nil (the default account) when it names none or one no longer stored.
  static func stored(_ id: String?, _ agent: String, _ accounts: [ControlOutput.Account]) -> String? {
    guard let id, accounts.contains(where: { $0.id == id && $0.agent == agent }) else { return nil }
    return id
  }

  /// The account a session of `agent` runs under when none is chosen: the project's own setting (which may be the
  /// default account and then stops the chain), else the console's, else the default account.
  public static func inherited(
    console: ControlOutput.Console, project: ControlOutput.Project?, agent: String, accounts: [ControlOutput.Account]
  ) -> String? {
    let consoleAccount = stored(console.accounts[agent] ?? nil, agent, accounts)
    guard let project else { return consoleAccount }
    switch project.accounts[agent] ?? .inherit {
    case .default: return nil
    case .account(let reference): return stored(reference.id, agent, accounts) ?? consoleAccount
    default: return consoleAccount
    }
  }

  /// Weekly resets less than this far apart count as the same deadline: one session window.
  private static let sessionWindowTolerance = 5 * 60 * 60 * 1_000
  private static let week = 7 * 24 * 60 * 60 * 1_000

  private struct WeeklySignal {
    var resetsAt: Int
    var remaining: Double
  }

  private static func isWeekly(_ window: ControlOutput.QuotaWindow) -> Bool {
    window.kind == .weekly || (window.kind == .creditPeriod && QuotaRules.creditPeriod(window) == .weekly)
  }

  /// The weekly window of `quota` that resets soonest and still has quota left. A window with no reset has not started,
  /// so it ranks as resetting one window length (a week when not given) from `now`.
  private static func expiringWeekly(_ quota: ControlOutput.AccountQuota?, now: Int) -> WeeklySignal? {
    var best: WeeklySignal?
    for window in quota?.windows ?? [] {
      guard isWeekly(window), window.usedPercent.isFinite, window.usedPercent < 100 else { continue }
      let resetsAt = window.resetsAt ?? now + (window.windowMinutes.map { $0 * 60_000 } ?? week)
      guard resetsAt > now else { continue }
      let candidate = WeeklySignal(resetsAt: resetsAt, remaining: max(0, 100 - window.usedPercent))
      if let held = best,
        candidate.resetsAt > held.resetsAt
          || (candidate.resetsAt == held.resetsAt && candidate.remaining <= held.remaining)
      {
        continue
      }
      best = candidate
    }
    return best
  }

  /// When the session window of `quota` that is running resets: one with quota left and a reset still ahead.
  private static func runningSessionReset(_ quota: ControlOutput.AccountQuota?, now: Int) -> Int? {
    var soonest: Int?
    for window in quota?.windows ?? [] {
      guard window.kind == .session, window.usedPercent.isFinite, window.usedPercent < 100,
        let resets = window.resetsAt, resets > now
      else { continue }
      if soonest.map({ resets < $0 }) ?? true { soonest = resets }
    }
    return soonest
  }

  /// The entry to use first among entries that are usable: those whose weekly reset is less than a session window
  /// after the soonest one are tied, and of them a running session window wins, the sooner session reset first, then
  /// the sooner weekly reset, then the larger remainder. Equal signals keep the order of `entries`.
  static func preferExpiringWeekly(_ entries: [ChoiceEntry], now: Int) -> ChoiceEntry? {
    let ranked: [(entry: ChoiceEntry, weekly: WeeklySignal, session: Int)] = entries.compactMap { entry in
      guard entry.isUsable, let weekly = expiringWeekly(entry.quota, now: now) else { return nil }
      return (entry, weekly, runningSessionReset(entry.quota, now: now) ?? Int.max)
    }
    guard let soonest = ranked.map(\.weekly.resetsAt).min() else { return nil }
    var best: (entry: ChoiceEntry, weekly: WeeklySignal, session: Int)?
    for signal in ranked where signal.weekly.resetsAt - soonest < sessionWindowTolerance {
      guard let held = best else {
        best = signal
        continue
      }
      let ahead =
        signal.session != held.session
        ? signal.session < held.session
        : signal.weekly.resetsAt != held.weekly.resetsAt
          ? signal.weekly.resetsAt < held.weekly.resetsAt : signal.weekly.remaining > held.weekly.remaining
      if ahead { best = signal }
    }
    return best?.entry
  }

  /// The entry that becomes usable soonest, among those kept off only by a used-up quota: usable when the window that
  /// blocks it resets, a blocking window with no reset counting as never. Equal times keep the order of `entries`.
  static func soonestAvailable(_ entries: [ChoiceEntry]) -> ChoiceEntry? {
    var best: ChoiceEntry?
    var bestAt = Int.max
    for entry in entries where entry.isOnlyUsedUp {
      let at = entry.exhaustedBy?.resetsAt ?? Int.max
      if best == nil || at < bestAt {
        best = entry
        bestAt = at
      }
    }
    return best
  }

  static func find(_ groups: [ChoiceGroup], _ choice: AccountChoice) -> (entry: ChoiceEntry, selectable: Bool)? {
    for group in groups {
      if let entry = group.entries.first(where: { $0.choice == choice }) { return (entry, group.selectable) }
    }
    return nil
  }

  /// The account a new session of `agent` opens on: with `autoSelect`, the one whose quota is to be spent first when
  /// one ranks; otherwise the account the project or console resolves to.
  static func openedOn(
    console: ControlOutput.Console, project: ControlOutput.Project?, agent: String, context: LaunchContext,
    groups: [ChoiceGroup]
  ) -> String? {
    if context.autoSelect,
      let preferred = preferExpiringWeekly(groups.first { $0.agent == agent }?.entries ?? [], now: context.now)
    {
      return preferred.account
    }
    return inherited(console: console, project: project, agent: agent, accounts: context.accounts)
  }

  /// `choice`, or when its account is not usable and its agent may be picked, the first account of the same agent that
  /// is, in the saved order; with none, an account kept off by something other than its quota moves to the first one
  /// only used up. Otherwise `choice` stays, for the caller to refuse.
  public static func avoidingUnavailable(_ choice: AccountChoice, _ groups: [ChoiceGroup]) -> AccountChoice {
    guard let group = groups.first(where: { $0.agent == choice.agent }), group.selectable,
      let held = find(groups, choice)?.entry, !held.isUsable
    else { return choice }
    let usable =
      group.entries.first(where: \.isUsable) ?? (held.isOnlyUsedUp ? nil : group.entries.first(where: \.isOnlyUsedUp))
    return usable.map { AccountChoice(agent: choice.agent, account: $0.account) } ?? choice
  }

  /// The account of `agent` a new session opens on, moved off one that cannot be used; with automatic selection and no
  /// usable account of the agent, the one that becomes usable soonest.
  public static func agentOpening(
    console: ControlOutput.Console, project: ControlOutput.Project?, agent: String, context: LaunchContext,
    groups: [ChoiceGroup]
  ) -> AccountChoice {
    let first = AccountChoice(
      agent: agent,
      account: openedOn(console: console, project: project, agent: agent, context: context, groups: groups))
    let choice = avoidingUnavailable(first, groups)
    guard context.autoSelect, let found = find(groups, choice), found.selectable, !found.entry.isUsable else {
      return choice
    }
    let soonest = soonestAvailable(groups.first { $0.agent == agent }?.entries ?? [])
    return soonest.map { AccountChoice(agent: agent, account: $0.account) } ?? choice
  }

  /// The initial choice of a new session. Automatic selection tries other added agents in listing order only when the
  /// preferred agent has no usable account; explicit picks do not pass through the agent fallback.
  public static func opening(
    console: ControlOutput.Console, project: ControlOutput.Project?, agent: String, context: LaunchContext,
    groups: [ChoiceGroup]
  ) -> AccountChoice {
    let initial = agentOpening(console: console, project: project, agent: agent, context: context, groups: groups)
    guard context.autoSelect else { return initial }
    let others = AgentRules.inListingOrder(context.addedAgents, groups.map(\.agent)).filter { $0 != agent }
    for candidate in [agent] + others {
      let choice =
        candidate == agent
        ? initial
        : avoidingUnavailable(
          AccountChoice(
            agent: candidate,
            account: openedOn(console: console, project: project, agent: candidate, context: context, groups: groups)
          ), groups)
      if let found = find(groups, choice), found.selectable, found.entry.isUsable { return choice }
    }
    return initial
  }

  /// What a control shows now: the user's pick while it is still an entry that may be chosen, else `initial`.
  public static func current(_ picked: AccountChoice?, initial: AccountChoice, groups: [ChoiceGroup]) -> AccountChoice {
    if let picked, let found = find(groups, picked), found.selectable { return picked }
    return initial
  }

  /// The stored account `account` names when its last sharing change did not finish and none runs now, which a session
  /// may be started on only after the user confirms it.
  public static func incomplete(
    _ account: String?, accounts: [ControlOutput.Account], sharing: [String: ControlOutput.AccountSharing]
  ) -> ControlOutput.Account? {
    guard let account, sharing[account]?.progress == nil else { return nil }
    return accounts.first { $0.id == account && $0.shareDefaultConfigIncomplete }
  }
}
