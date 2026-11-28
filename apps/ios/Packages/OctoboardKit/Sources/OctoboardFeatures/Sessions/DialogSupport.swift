import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension Localizer {
  /// How client logic words its sentences in the language shown.
  var words: RequestSentence.Words {
    let l = self
    return RequestSentence.Words(
      shared: { key, arguments in l.shared(key, arguments: arguments) },
      app: { key, arguments in l.app(key, arguments: arguments) },
      isolate: { l.isolated($0) }, list: { ListWording.joined($0, locale: l.locale) })
  }

  /// An agent's name: the shared label of a built-in provider, else the one the daemon serves.
  func providerLabel(_ agent: String, _ providers: [ControlOutput.ProviderInfo]) -> String {
    let key = "provider.\(agent).label"
    if hasShared(key) { return shared(key) }
    return providers.first { $0.id == agent }?.label ?? agent
  }

  /// "2d 3h", "1h 57m" or "12m" until `resetsAt`.
  func countdown(until resetsAt: Int, now: Int) -> String {
    let left = QuotaRules.countdown(until: resetsAt, now: now)
    if left.days > 0 { return shared("quota.duration.days", number(left.days), number(left.hours)) }
    if left.hours > 0 { return shared("quota.duration.hours", number(left.hours), number(left.minutes)) }
    return shared("quota.duration.minutes", number(left.minutes))
  }

  /// "resets in 2h", "resets now", or nil when the agent gives no reset time.
  func resets(_ window: ControlOutput.QuotaWindow, now: Int) -> String? {
    guard let at = window.resetsAt else { return nil }
    return at <= now ? shared("quota.resetsNow") : shared("quota.resetsIn", countdown(until: at, now: now))
  }

  /// That an account is used up, and when `window` resets where the agent says: "Limit reached · resets in 2h".
  func usedUpNote(_ window: ControlOutput.QuotaWindow, now: Int) -> String {
    [shared("quota.usedUp"), resets(window, now: now)].compactMap { $0 }.joined(separator: " · ")
  }

  /// The window named inside a sentence.
  func windowPhrase(
    _ window: ControlOutput.QuotaWindow, naming: ControlOutput.QuotaWindowNaming?, windows: [ControlOutput.QuotaWindow]
  ) -> String {
    switch QuotaWording.phrase(window, naming: naming, windows: windows) {
    case .key(let key)?: shared(key)
    case .model(let key, let model)?: shared(key, isolated(model))
    case nil: ""
    }
  }

  @MainActor
  /// Why the chosen account cannot run a session, as the error text under the account field.
  func problem(_ problem: AccountProblem, store: DeviceStore, now: Int) -> String {
    switch problem {
    case .disabled(let name): shared("accountChoice.disabled.description", isolated(name), shared("settings.title"))
    case .signedOut(let name, let agent, let account):
      signedOut(
        name: name, store: store, agent: agent, account: account, otherwise: "accountChoice.signedOut.description")
    case .changingSharing(let name): shared("accountChoice.sharingChange.description", isolated(name))
    }
  }
}

/// The terminal appearance the app reports: the colour scheme it shows.
extension ColorScheme {
  var terminalAppearance: TerminalAppearance { self == .dark ? .dark : .light }
}
