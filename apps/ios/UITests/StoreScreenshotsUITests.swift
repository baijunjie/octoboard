import XCTest

final class StoreScreenshotsUITests: UITestCase {
  /// The capture script enables this only on a new, disposable iPad.
  @MainActor
  func testFullScreen() throws {
    try XCTSkipUnless(ProcessInfo.processInfo.environment["OCTOBOARD_STORE_IPAD"] == "1")
    let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
    settings.launchArguments = ["-AppleLanguages", "(en)"]
    settings.launch()
    settings.staticTexts["Multitasking & Gestures"].firstMatch.waitOrFail().tap()
    settings.staticTexts["Full Screen Apps"].firstMatch.waitOrFail().tap()
    XCUIDevice.shared.press(.home)
  }
}
