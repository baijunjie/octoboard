import Foundation

/// The control an error alert offers besides its words, for the remedies the desktop's alert gives one
/// (`recoveryAction` in `packages/ui/src/components/alerts/ErrorGuidance.tsx`), the remedy being how the alert
/// classifies the failure (`ErrorClassification`).
public enum ErrorRemedy: Equatable, Sendable {
  /// Opens Settings at Agent accounts.
  case manageAccounts
  /// Opens Settings at Agent accounts with the Add agent dialog in front.
  case addAgent
  /// Opens the page Git is downloaded from (`GitRetry.downloadURL`).
  case downloadGit

  /// The control of the remedy `recovery`, nil for one with nothing to open. The desktop's Change model for the session
  /// the alert is about (`changeModelSetting`, `modelChange`) is not offered: the app's alert has no session to open it
  /// for.
  public static func of(recovery: String) -> ErrorRemedy? {
    switch recovery {
    case "account", "accountDisabled", "accountNotSignedIn", "resetCreditLogin", "addedAgents": .manageAccounts
    case "agentNotAdded": .addAgent
    case "installGit", "installGitNoRetry": .downloadGit
    default: nil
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
