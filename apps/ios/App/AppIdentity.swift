import Foundation
import OctoboardFeatures

/// Facts about the application that come from the repository's application configuration through the build settings
/// and the generated `GeneratedAppConfig`, never typed into the app.
enum AppIdentity {
  /// The application's name: the bundle's display name, set from `config/app.json`.
  static var name: String {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? ""
  }

  /// The app's own version.
  static var version: String {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
  }

  /// What About shows.
  static var info: AppInfo {
    AppInfo(
      name: name, version: version, websiteURL: GeneratedAppConfig.websiteURL,
      repositoryURL: GeneratedAppConfig.repositoryURL, issueURL: GeneratedAppConfig.issueURL,
      license: GeneratedAppConfig.license, copyrightYear: GeneratedAppConfig.copyrightYear,
      author: GeneratedAppConfig.author)
  }
}
