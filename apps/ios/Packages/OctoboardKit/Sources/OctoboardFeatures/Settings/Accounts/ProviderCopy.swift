import OctoboardClient
import SwiftUI

/// Wording a provider keeps in its own module, reached only through `provider.<id>.<name>` keys the shared table holds
/// for the keys `shared-keys.json` matches by pattern, so the app names no provider. A message shows only as the table
/// holds it, with no argument to fill (`ProviderSettings.needsNoArguments`): the module's `{agent}` and references are
/// not generated, so a message that takes one falls back to the generic wording the caller passes.
enum ProviderCopy {
  /// The message under `key` when the shared table has it and it needs no argument, else nil.
  static func text(_ l: Localizer, _ key: String) -> String? {
    guard l.hasShared(key) else { return nil }
    let text = l.shared(key)
    return ProviderSettings.needsNoArguments(text) ? text : nil
  }

  /// A provider's message `name` about a setting it declares.
  static func setting(_ l: Localizer, agent: String, setting: String, _ name: String) -> String? {
    text(l, ProviderSettings.messageKey(agent: agent, setting: setting, name))
  }
}
