import OctoboardClient
import OctoboardProtocol

extension Localizer {
  /// How to log an account of `agent` in with the agent's own command (`SignInHint`), naming `displayedDir`, the
  /// account's configuration directory as the host's paths are displayed, isolated in its own direction.
  func signInHint(agent: String, displayedDir: String) -> String {
    shared(SignInHint.key(agent: agent, has: hasShared), isolated(displayedDir))
  }

  /// The hint for an account (nil for the default one) where its provider has no login flow and its configuration
  /// directory is known; nil otherwise, where the advice to log in stands.
  @MainActor
  func signInHint(store: DeviceStore, agent: String, account: String?) -> String? {
    guard !AccountCapabilities.offersLoginFlow(store.providers, agent: agent),
      let dir = SignInHint.configDir(in: store, agent: agent, account: account)
    else { return nil }
    return signInHint(agent: agent, displayedDir: HostPath.display(dir, paths: store.hostPaths))
  }

  /// Why the account `name` cannot run a session because it is not logged in: with the provider's own way to log in
  /// where it has one to say (`accountChoice.signedOut.descriptionHint`), else the sentence under `otherwise`.
  @MainActor
  func signedOut(name: String, store: DeviceStore, agent: String, account: String?, otherwise: String) -> String {
    signInHint(store: store, agent: agent, account: account).map {
      shared("accountChoice.signedOut.descriptionHint", isolated(name), $0)
    } ?? shared(otherwise, isolated(name))
  }
}
