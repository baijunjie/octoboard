import Foundation
import OctoboardProtocol

/// The account pickers of the workspace and project dialogs, ported from the UI's `dialogs/accountOptions.tsx` and
/// `accounts/accountInheritance.ts`: which accounts a picker offers, how a project's three-state account is keyed, and
/// which account a session of the project resolves to.
public enum AccountPickers {
  /// An account in a picker. One that is turned off is offered only while a form holds it.
  public struct Offer: Identifiable, Equatable, Sendable {
    public var key: String
    public var name: String
    /// The account is turned off: a lasting preference may still name it, and sessions on it are refused.
    public var off: Bool
    public var id: String { key }
  }

  /// `entries` as a picker offers them: a turned-off account is left out, but for those whose key is among `kept` (the
  /// one picked now and the one saved when the dialog opened, so the user can pick it back).
  public static func offers(_ entries: [ChoiceEntry], key: (ChoiceEntry) -> String, kept: [String]) -> [Offer] {
    entries.map { Offer(key: key($0), name: $0.name, off: $0.disabled) }
      .filter { !$0.off || kept.contains($0.key) }
  }

  // MARK: Workspace

  /// A workspace's picker key: the account id, empty for the agent's default account.
  public static func workspaceKey(_ account: String?) -> String { account ?? "" }

  public static func workspaceAccount(key: String) -> String? { key.isEmpty ? nil : key }

  /// The account `id` names for `agent`: nil, the default account, when it names none or one no longer stored.
  public static func stored(_ id: String?, agent: String, accounts: [ControlOutput.Account]) -> String? {
    guard let id, accounts.contains(where: { $0.id == id && $0.agent == agent }) else { return nil }
    return id
  }

  // MARK: Project

  /// A project's picker key: empty inherits the workspace's reference, `default` and `account:<id>` cannot be taken for
  /// one another or for an id.
  public static func projectKey(_ account: ControlOutput.ProjectAccount) -> String {
    switch account {
    case .account(let named): "account:\(named.id)"
    case .default: "default"
    case .inherit, .unrecognized: ""
    }
  }

  public static func projectAccount(key: String) -> ControlOutput.ProjectAccount {
    if key.hasPrefix("account:") { return .account(.init(id: String(key.dropFirst("account:".count)))) }
    return key == "default" ? .default : .inherit
  }

  /// The key a choice entry has in a project's picker.
  public static func projectKey(_ entry: ChoiceEntry) -> String {
    entry.account.map { "account:\($0)" } ?? "default"
  }

  /// `reference`, a project's setting for `agent`'s account, as the daemon reads it: one to an account no longer stored
  /// counts as inheriting.
  public static func settled(
    _ reference: ControlOutput.ProjectAccount, agent: String, accounts: [ControlOutput.Account]
  ) -> ControlOutput.ProjectAccount {
    if case .account(let named) = reference, stored(named.id, agent: agent, accounts: accounts) == nil {
      return .inherit
    }
    return reference
  }

  /// The account a project session of the agent runs under: the project's own setting, which may be the default account
  /// and then stops the chain, else the workspace's (`workspaceAccount`, nil for none).
  public static func resolved(_ own: ControlOutput.ProjectAccount, workspaceAccount: String?) -> String? {
    switch own {
    case .default: nil
    case .account(let named): named.id
    case .inherit, .unrecognized: workspaceAccount
    }
  }
}
