import Testing
import UIKit

/// The Info.plist of the built app, which the build merges from `App/Info.plist` and the settings of `project.yml`.
@MainActor
@Suite struct InfoPlistTests {
  @Test func theAppHasOneWindow() throws {
    let manifest = try #require(
      Bundle.main.object(forInfoDictionaryKey: "UIApplicationSceneManifest") as? [String: Any])
    #expect(manifest["UIApplicationSupportsMultipleScenes"] as? Bool == false)
    #expect(manifest["UISceneConfigurations"] != nil)
    #expect(!UIApplication.shared.supportsMultipleScenes)
  }

  @Test func theWindowStillResizes() {
    #expect(Bundle.main.object(forInfoDictionaryKey: "UIRequiresFullScreen") == nil)
  }
}
