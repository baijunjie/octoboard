import OctoboardClient
import SwiftUI

/// What About shows of the application: its name and version, from the bundle, and its links, license and copyright,
/// from the repository's application configuration through the app target's generated source.
public struct AppInfo: Sendable {
  public var name: String
  public var version: String
  public var websiteURL: String
  public var repositoryURL: String
  public var issueURL: String
  public var license: String
  public var copyrightYear: String
  public var author: String

  public init(
    name: String, version: String, websiteURL: String, repositoryURL: String, issueURL: String, license: String,
    copyrightYear: String, author: String
  ) {
    self.name = name
    self.version = version
    self.websiteURL = websiteURL
    self.repositoryURL = repositoryURL
    self.issueURL = issueURL
    self.license = license
    self.copyrightYear = copyrightYear
    self.author = author
  }

  public static let empty = AppInfo(
    name: "", version: "", websiteURL: "", repositoryURL: "", issueURL: "", license: "", copyrightYear: "", author: "")

  /// What About says of the license and copyright, which the screen and the settings search word alike.
  public var settingsAbout: SettingsAbout {
    SettingsAbout(license: license, copyrightYear: copyrightYear, author: author)
  }
}

extension EnvironmentValues {
  @Entry public var appInfo: AppInfo = .empty
  /// The settings the app holds itself, the same for every device.
  @Entry public var clientSettings: ClientSettingsStore? = nil
  @Entry public var appLock: AppLock? = nil
  @Entry public var systemNotifications: SystemNotifications? = nil
  @Entry public var remoteSubscriptions: RemoteSubscriptions? = nil
}

extension ClientSettings.Theme {
  /// The colour scheme the theme asks for; nil follows the system.
  var colorScheme: ColorScheme? {
    switch self {
    case .light: .light
    case .dark: .dark
    case .system: nil
    }
  }
}

extension EnvironmentValues {
  /// The device whose screen a view is on, which a dialog's failure alert reads for what its Issue report says of the
  /// device (its records' names, its home directory, its daemon's release), its provider's own way to log in, and the
  /// remedy it opens there; set by `DeviceScreen`, nil outside a device's screen.
  @Entry public var deviceClient: DeviceClient? = nil
}
