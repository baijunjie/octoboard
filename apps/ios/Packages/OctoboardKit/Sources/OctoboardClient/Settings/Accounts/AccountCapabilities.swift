import Foundation
import OctoboardProtocol

/// What a provider lets the accounts section offer, read from the capabilities the daemon declares for it (ported from
/// the desktop UI's `offersOwnedAccounts` and `offersLoginFlow`). A provider the daemon does not serve offers neither.
public enum AccountCapabilities {
  /// Whether the provider can give accounts beyond the default one a directory each (`capabilities.owned_accounts`):
  /// where it cannot, no Add account is offered for it and its list shows the default account only.
  public static func offersOwnedAccounts(_ providers: [ControlOutput.ProviderInfo], agent: String) -> Bool {
    providers.first { $0.id == agent }?.capabilities.ownedAccounts == true
  }

  /// Whether an account of the provider can be signed in without a terminal (`capabilities.login_flow`), which is what
  /// Log in drives. Where it cannot, an account that is not logged in says how to log in with the agent's own command
  /// instead (`SignInHint`).
  public static func offersLoginFlow(_ providers: [ControlOutput.ProviderInfo], agent: String) -> Bool {
    providers.first { $0.id == agent }?.capabilities.loginFlow == true
  }

  /// The agents an account may be added for: those of `listed` whose provider has owned accounts.
  public static func addingAccounts(_ listed: [String], providers: [ControlOutput.ProviderInfo]) -> [String] {
    listed.filter { offersOwnedAccounts(providers, agent: $0) }
  }
}
