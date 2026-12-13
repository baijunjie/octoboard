import Foundation

/// The control an error alert offers besides its words, for the remedies the desktop's alert gives one
/// (`recoveryAction` in `packages/ui/src/components/alerts/ErrorGuidance.tsx`), the remedy being how the alert
/// classifies the failure (`ErrorClassification`). As the desktop's `RecoveryAction` kinds, a remedy is done on the
/// device the failure came from (`device`), or is a link out (`link`), which needs no device.
public enum ErrorRemedy: Equatable, Sendable {
  /// Done on the failure's device: Settings at Agent accounts, or Change model for the session the alert is about.
  case device(DeviceRemedy)
  /// A page the interface opens.
  case link(LinkRemedy)

  /// Opens Settings at Agent accounts.
  public static let manageAccounts = ErrorRemedy.device(.settings(SettingsRequest(addAgent: false)))
  /// Opens Settings at Agent accounts with the Add agent dialog in front.
  public static let addAgent = ErrorRemedy.device(.settings(SettingsRequest(addAgent: true)))
  /// Opens Change model for the session the alert is about.
  public static let changeModel = ErrorRemedy.device(.sessionModel)
  /// Opens the page Git is downloaded from.
  public static let downloadGit = ErrorRemedy.link(.downloadGit)

  /// The control of the remedy `recovery`, nil for one with nothing to open.
  public static func of(recovery: String) -> ErrorRemedy? {
    switch recovery {
    case "account", "accountDisabled", "accountNotSignedIn", "resetCreditLogin", "addedAgents": .manageAccounts
    case "agentNotAdded": .addAgent
    case "changeModelSetting", "modelChange": .changeModel
    case "installGit", "installGitNoRetry": .downloadGit
    default: nil
    }
  }
}

/// A remedy done on the device a failure came from (the desktop's `settings` and `sessionModel` kinds).
public enum DeviceRemedy: Equatable, Sendable {
  /// Settings at Agent accounts, as the request says.
  case settings(SettingsRequest)
  /// Change model for the session the alert is about.
  case sessionModel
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

/// A request that a device's Settings be opened at Agent accounts, made from outside that device's screen (an alert's
/// remedy button); the device's screen takes it up once and clears it.
public struct SettingsRequest: Equatable, Sendable {
  /// Whether the Add agent dialog is put in front.
  public var addAgent: Bool

  public init(addAgent: Bool) { self.addAgent = addAgent }
}
