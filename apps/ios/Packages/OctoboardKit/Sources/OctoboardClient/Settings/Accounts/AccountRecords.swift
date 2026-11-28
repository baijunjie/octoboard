import Foundation
import OctoboardProtocol

/// What the stored records say of an account (`null` for an agent's default account, which is not a record): ported
/// from the UI's `accounts/accountRecords.ts`, `useAccountDisabled` and `quotaFormat.ts`'s `loginStateOf`.
public enum AccountRecords {
  /// Whether the user turned the account off for new work.
  public static func isDisabled(_ settings: ControlOutput.Settings?, agent: String, account: String?) -> Bool {
    guard let settings else { return false }
    guard let account else { return settings.disabledDefaultAccounts.contains(agent) }
    return settings.accounts.first { $0.id == account && $0.agent == agent }?.disabled ?? false
  }

  /// The last reading of the account's quota, which also says its plan and email.
  public static func quota(
    _ quotas: [ControlOutput.AccountQuota], agent: String, account: String?
  ) -> ControlOutput.AccountQuota? {
    quotas.first { $0.agent == agent && $0.account == account }
  }

  /// Whether the account is logged in as far as its reading says.
  public enum LoginState: Equatable, Sendable {
    case loggedIn, notLoggedIn
  }

  /// `notLoggedIn` when the reading says so, `loggedIn` when it holds a window of a known kind (the last good windows
  /// of a failed one count) or carries an email with no failure, nil otherwise: a reading still to come, a failed one
  /// with nothing read before, or one with no known window and no email, which is how the daemon serves a reading that
  /// cannot tell whether the account is signed in.
  public static func loginState(_ quota: ControlOutput.AccountQuota?) -> LoginState? {
    guard let quota else { return nil }
    if QuotaRules.isSignedOut(quota) { return .notLoggedIn }
    let known = quota.windows.contains { window in
      if case .unrecognized = window.kind { return false }
      return true
    }
    if known { return .loggedIn }
    return quota.unavailable == nil && !(quota.email ?? "").isEmpty ? .loggedIn : nil
  }

  /// The login of the account the store holds: one that runs, or the last that ended while connected.
  @MainActor
  public static func login(in store: DeviceStore, agent: String, account: String?) -> ControlOutput.AccountLogin? {
    store.accountLogins["\(agent)/\(account ?? "")"]
  }

  /// Whether the login has not ended: the CLI is running and the user may cancel it.
  public static func isActive(_ login: ControlOutput.AccountLogin?) -> Bool {
    guard let login else { return false }
    return login.status == .starting || login.status == .waiting
  }

  /// The name an agent's default account is shown under: the one the user gave it, else `fallback` (the client's own
  /// word for it).
  public static func defaultName(_ settings: ControlOutput.Settings?, agent: String, fallback: String) -> String {
    let given = settings?.defaultAccountNames[agent]?.trimmingCharacters(in: .whitespacesAndNewlines)
    return given.flatMap { $0.isEmpty ? nil : $0 } ?? fallback
  }

  /// Whether the user has given an agent's default account a name of its own.
  public static func isRenamed(_ settings: ControlOutput.Settings?, agent: String) -> Bool {
    defaultName(settings, agent: agent, fallback: "") != ""
  }

  /// The agent's accounts in the user's saved order, the default account (nil) among them.
  public static func ordered(_ settings: ControlOutput.Settings?, agent: String) -> [ControlOutput.Account?] {
    AccountRules.ordered(agent, settings?.accounts ?? [], settings?.accountOrder ?? [:])
  }
}

/// A login's presentation, ported from `AccountLoginDialog.tsx` and `useOpenLoginPages`: what the login screen shows
/// and whether the phone opens the authorization page.
public enum LoginPresentation {
  public enum Step: Equatable, Sendable {
    /// The CLI is starting, or its login has not been seen yet.
    case starting
    /// Waiting for the user to authorize: with the page to open and the code to confirm there, where the flow has them.
    case waiting(code: String?, url: URL?, openedByHost: Bool)
    case succeeded
    case cancelled
    case failed(ControlOutput.LoginFailure?)
    case timedOut
    /// A status of a newer daemon, which cannot be followed.
    case unknown
  }

  public static func step(_ login: ControlOutput.AccountLogin?) -> Step {
    guard let login else { return .starting }
    switch login.status {
    case .starting: return .starting
    case .waiting:
      return .waiting(
        code: login.deviceCode, url: login.authorizationUrl.flatMap(URL.init(string:)),
        openedByHost: login.openedByAgent)
    case .succeeded: return .succeeded
    case .cancelled: return .cancelled
    case .failed: return .failed(login.failure)
    case .timedOut: return .timedOut
    case .unrecognized: return .unknown
    }
  }

  /// The page the phone opens by itself: the authorization page of a login this device started, as soon as the daemon
  /// has it, unless the agent's own CLI opens it on the host (a flow that runs there, which the phone only offers to
  /// open again, beside the code to confirm).
  public static func pageToOpen(_ step: Step, startedHere: Bool) -> URL? {
    guard startedHere, case .waiting(_, let url, let openedByHost) = step, !openedByHost else { return nil }
    return url
  }

  /// The page the screen offers to open again, whichever device opened it first.
  public static func pageToReopen(_ step: Step) -> URL? {
    if case .waiting(_, let url, _) = step { return url }
    return nil
  }

  /// Whether the screen is over: the login ended in a way that has nothing more to show, or is one of a newer daemon.
  public static func closesScreen(_ step: Step) -> Bool {
    switch step {
    case .succeeded, .cancelled, .unknown: true
    default: false
    }
  }
}
