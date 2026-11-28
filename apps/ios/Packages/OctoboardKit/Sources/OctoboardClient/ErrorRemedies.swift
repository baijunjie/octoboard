import Foundation

/// A failure remedy with an external page to open.
public enum ErrorRemedy: Equatable, Sendable {
  case link(LinkRemedy)

  public static let downloadGit = ErrorRemedy.link(.downloadGit)

  public static func of(recovery: String) -> ErrorRemedy? {
    switch recovery {
    case "installGit", "installGitNoRetry": .downloadGit
    default: nil
    }
  }

  public static func needsHostAccounts(_ recovery: String?) -> Bool {
    switch recovery {
    case "account", "accountDisabled", "accountNotSignedIn", "noUsableAccount", "quotaUsedUp", "resetCreditLogin",
      "addedAgents", "agentNotAdded":
      true
    default: false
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
