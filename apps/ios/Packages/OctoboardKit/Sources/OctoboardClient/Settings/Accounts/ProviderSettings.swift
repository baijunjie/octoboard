import Foundation
import OctoboardProtocol

/// The settings a provider declares for its agent (`ProviderInfo.settings`) and the user's values of them
/// (`Settings.providerSettings`), ported from `AgentProviderSettings.tsx` and `providerSettingCopy.tsx`. The app holds
/// no list of them: it renders what the daemon declares, worded by the provider's own messages where the shared table
/// has them.
public enum ProviderSettings {
  /// The user's stored value of a setting; nil is unset.
  public static func stored(
    _ settings: ControlOutput.Settings?, agent: String, setting: String
  ) -> ControlOutput.SettingValue? {
    (settings?.providerSettings[agent]?[setting] ?? nil)
  }

  /// A switch's value: the user's choice, else its default.
  public static func switchValue(_ descriptor: ControlOutput.SettingDescriptor, stored: ControlOutput.SettingValue?)
    -> Bool
  {
    if case .bool(let value)? = stored { return value }
    if case .switch(let kind) = descriptor.kind { return kind.default == .on }
    return false
  }

  /// A choice's value: the user's choice, nil while it follows each account's own configuration.
  public static func choiceValue(_ stored: ControlOutput.SettingValue?) -> String? {
    if case .string(let value)? = stored { return value }
    return nil
  }

  /// The key of a provider's message about a setting (`provider.<id>.setting.<setting>.<name>`).
  public static func messageKey(agent: String, setting: String, _ name: String) -> String {
    "provider.\(agent).setting.\(setting).\(name)"
  }

  /// A setting id read as words, for a choice or setting the provider's messages do not word (`read_only` as "Read
  /// only").
  public static func words(_ id: String) -> String {
    let spaced = id.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
    return spaced.prefix(1).uppercased() + spaced.dropFirst()
  }

  /// Whether a message of a provider's module can be shown as the shared table holds it: its format names no argument,
  /// since the table is generated without the provider's `{agent}` and references, which the app cannot fill without
  /// knowing the provider.
  public static func needsNoArguments(_ format: String) -> Bool {
    !format.contains(/%\d+\$@/)
  }
}
