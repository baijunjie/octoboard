import Foundation

/// The control an error alert offers besides its words, for the core daemon codes whose recovery is in Settings:
/// ported from `errors/codes.ts` (each code's `recovery`) and `components/alerts/ErrorGuidance.tsx` (`recoveryAction`).
public enum ErrorRemedy: Equatable, Sendable {
  /// Opens Settings at Agent accounts.
  case manageAccounts
  /// Opens Settings at Agent accounts with the Add agent dialog in front.
  case addAgent

  /// The remedy of a daemon code, nil for one with none.
  public static func of(code: String) -> ErrorRemedy? {
    switch code {
    case "account_disabled", "account_not_signed_in", "reset_credit_not_signed_in", "unknown_account",
      "agent_already_added", "agent_order_invalid":
      .manageAccounts
    case "agent_not_added":
      .addAgent
    default:
      nil
    }
  }

  /// Whether Settings opens with the Add agent dialog in front.
  public var putsAddAgentInFront: Bool { self == .addAgent }
}

/// A request that a device's Settings be opened at Agent accounts, made from outside that device's screen (an error
/// alert's remedy button); the device's screen takes it up once and clears it.
public struct SettingsRequest: Equatable, Sendable {
  public var addAgent: Bool

  public init(addAgent: Bool) { self.addAgent = addAgent }

  public init(_ remedy: ErrorRemedy) { self.init(addAgent: remedy.putsAddAgentInFront) }
}
