import Foundation

/// The control an error alert offers besides its words, for the remedies the desktop's alert gives one
/// (`recoveryAction` in `packages/ui/src/components/alerts/ErrorGuidance.tsx`), the remedy being how the alert
/// classifies the failure (`ErrorClassification`). As the desktop's `RecoveryAction` kinds, a remedy opens Settings on
/// the device the failure came from (`settings`), or is a link out (`link`), which needs no device. The desktop's
/// third kind, Change model for the session an alert is about, has no surface here: the one failure that gives it
/// (`ErrorClassifier.modelChangeRecovery`) is the Change model dialog's own, which stays open under its alert.
public enum ErrorRemedy: Equatable, Sendable {
  /// Settings at Agent accounts on the failure's device, as the request says.
  case settings(SettingsRequest)
  /// A page the interface opens.
  case link(LinkRemedy)

  /// Opens Settings at Agent accounts.
  public static let manageAccounts = ErrorRemedy.settings(SettingsRequest(addAgent: false))
  /// Opens Settings at Agent accounts with the Add agent dialog in front.
  public static let addAgent = ErrorRemedy.settings(SettingsRequest(addAgent: true))
  /// Opens the page Git is downloaded from.
  public static let downloadGit = ErrorRemedy.link(.downloadGit)

  /// The control of the remedy `recovery`, nil for one with nothing to open here.
  public static func of(recovery: String) -> ErrorRemedy? {
    switch recovery {
    case "account", "accountDisabled", "accountNotSignedIn", "resetCreditLogin", "addedAgents": .manageAccounts
    case "agentNotAdded": .addAgent
    case "installGit", "installGitNoRetry": .downloadGit
    default: nil
    }
  }
}

/// A remedy that is a page to open (the desktop's `link` kind).
public enum LinkRemedy: Equatable, Sendable {
  /// The page Git is downloaded from.
  case downloadGit

  /// The page's address.
  public var url: URL {
    switch self {
    case .downloadGit: GitRetry.downloadURL
    }
  }
}

/// A request that a device's Settings be opened at Agent accounts: from outside that device's screen (the error
/// alert's remedy button), which the device's screen takes up once and clears, opening Settings as its sheet in the
/// place of whatever sheet is open (`replacing`); or from a dialog's failure alert, which draws Settings over its
/// dialog, puts it in the place of a dialog with nothing left to try, or, within Settings, steers that Settings to
/// Agent accounts, closing the sheet or page the alert stood over.
public struct SettingsRequest: Equatable, Sendable {
  /// Whether the Add agent dialog is put in front.
  public var addAgent: Bool

  public init(addAgent: Bool) { self.addAgent = addAgent }
}
