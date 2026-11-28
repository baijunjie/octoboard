import Foundation
import OctoboardProtocol

/// How to log an account in where the provider has no login flow (`SignInHint.tsx`): the provider's own `signInHint`,
/// which names the command of the agent's own CLI, else a sentence that names no agent and no command. Both take the
/// account's configuration directory as their one argument, the directory the CLI has to be pointed at.
public enum SignInHint {
  /// The key of the hint for provider `agent`, `has` saying whether the shared table holds a key.
  public static func key(agent: String, has: (String) -> Bool) -> String {
    let own = "provider.\(agent).signInHint"
    return has(own) ? own : "settings.accounts.signInHint"
  }

  /// The configuration directory of an account (`nil` for the default one) as the hint names it: a stored account's
  /// own, the default account's as the daemon found it, else the provider's usual one under the home directory; nil
  /// where none is known, when no hint is shown.
  @MainActor
  public static func configDir(in store: DeviceStore, agent: String, account: String?) -> String? {
    let found: String?
    if let account {
      found = store.settings?.accounts.first { $0.id == account }?.configDir
    } else {
      found =
        store.agentAvailability.first { $0.agent == agent }?.defaultAccountDir
        ?? store.provider(agent).map { "~/\($0.defaultConfigDir)" }
    }
    return found.flatMap { $0.isEmpty ? nil : $0 }
  }

  /// The account an error asks to have logged in, where its provider's own way to log in replaces the advice to log in
  /// and the way to Settings (`useSignInHintOf`): the agent and the configuration directory, as the host names it.
  public struct Target: Equatable, Sendable {
    public var agent: String
    public var dir: String

    public init(agent: String, dir: String) {
      self.agent = agent
      self.dir = dir
    }
  }

  /// The target of an `account_not_signed_in` that names a served provider (`agent_id`) with no login flow, with the
  /// directory the daemon names (`config_dir`), else, for the default account, the one the agent's availability gives,
  /// else the provider's usual one; nil for any other failure, a provider with a flow or one this client does not
  /// serve, and an older daemon's error that names no agent.
  @MainActor
  public static func target(of error: DaemonError, in store: DeviceStore) -> Target? {
    guard error.code == "account_not_signed_in", let agent = error.params["agent_id"], !agent.isEmpty,
      store.provider(agent) != nil, !AccountCapabilities.offersLoginFlow(store.providers, agent: agent)
    else { return nil }
    let named = error.params["config_dir"].flatMap { $0.isEmpty ? nil : $0 }
    guard let dir = named ?? configDir(in: store, agent: agent, account: nil) else { return nil }
    return Target(agent: agent, dir: dir)
  }

  /// Whether the account says how to log in with the agent's own command: its provider has no login flow, it reads as
  /// not logged in and is not turned off.
  public static func shows(
    providers: [ControlOutput.ProviderInfo], agent: String, loginState: AccountRecords.LoginState?, disabled: Bool
  ) -> Bool {
    !disabled && loginState == .notLoggedIn && !AccountCapabilities.offersLoginFlow(providers, agent: agent)
  }
}
