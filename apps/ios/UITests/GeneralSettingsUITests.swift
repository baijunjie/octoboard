import XCTest

final class GeneralSettingsUITests: UITestCase {
  @MainActor
  private var languagePicker: XCUIElement { app.buttons["app-language"].firstMatch }

  @MainActor
  private var lockSwitch: XCUIElement { app.switches["app-lock"].firstMatch }

  @MainActor
  private func openSettings(settings: String = "Settings") {
    homeTab(settings).waitOrFail().tap()
    app.navigationBars[settings].waitOrFail()
  }

  @MainActor
  private func enterGeneral(_ title: String = "General") {
    if !usesHomeColumns { tap(title) }
    app.navigationBars[title].waitOrFail()
    languagePicker.waitOrFail()
  }

  @MainActor
  private func leaveGeneral(_ title: String, settings: String) {
    if !usesHomeColumns { app.navigationBars[title].buttons[settings].waitOrFail().tap() }
    app.navigationBars[settings].waitOrFail()
  }

  @MainActor
  func testGeneralContainsLanguageAndNotifications() {
    launch(demo: false)
    openSettings()
    let general = button("General").waitOrFail()
    let appearance = button("Appearance").waitOrFail()
    let security = button("Security").waitOrFail()
    XCTAssertLessThan(general.frame.midY, appearance.frame.midY)
    XCTAssertLessThan(appearance.frame.midY, security.frame.midY)
    let notifications = button("local-notifications")
    if usesHomeColumns {
      XCTAssertTrue(general.isSelected)
      XCTAssertLessThanOrEqual(general.frame.maxX, languagePicker.waitOrFail().frame.minX)
    } else {
      XCTAssertFalse(languagePicker.exists)
      XCTAssertFalse(notifications.exists)
    }
    enterGeneral()
    expectDetailTabs()
    XCTAssertLessThan(languagePicker.frame.midY, notifications.waitOrFail().frame.midY)
    leaveGeneral("General", settings: "Settings")
    tap("Appearance")
    button(startingWith: "Theme").waitOrFail()
    XCTAssertFalse(languagePicker.exists)
    XCTAssertFalse(notifications.exists)
  }

  @MainActor
  private func selectLanguage(_ name: String) {
    languagePicker.waitOrFail().tap()
    tapMenuItem(name)
  }

  @MainActor
  private func expectLanguage(_ value: String) {
    let row = languagePicker.waitOrFail()
    eventually("The language picker did not show \(value)") {
      row.label.contains(value) || (row.value as? String) == value
    }
  }

  @MainActor
  private func toggleLock(to value: String) {
    let control = lockSwitch.waitOrFail()
    let nested = control.switches.firstMatch
    nested.exists ? nested.tap() : control.tap()
    eventually("The app lock switch did not change") { control.value as? String == value }
  }

  @MainActor
  func testLanguageChangesWithoutADeviceAndSurvivesRelaunch() {
    launch(demo: false)
    openSettings()
    enterGeneral()
    expectLanguage("Follow system")
    selectLanguage("Deutsch")
    leaveGeneral("Allgemein", settings: "Einstellungen")
    homeTab("Sitzungen").waitOrFail().tap()
    text("Bitte zuerst ein Gerät verbinden").waitOrFail()

    app.terminate()
    launch(demo: false, reset: false)
    openSettings(settings: "Einstellungen")
    enterGeneral("Allgemein")
    expectLanguage("Deutsch")
    selectLanguage("Systemsprache")
    app.navigationBars["General"].waitOrFail()
    expectLanguage("Follow system")
  }

  @MainActor
  func testConnectedDeviceAndItsSheetUseTheLocalLanguage() {
    launch(["-demoDevice", "0", "-demoDaemonLanguage", "ja"])
    homeTab("Sessions").waitOrFail()
    openSettings()
    enterGeneral()
    selectLanguage("Deutsch")
    leaveGeneral("Allgemein", settings: "Einstellungen")
    homeTab("Geplante Aufgaben").waitOrFail().tap()
    app.navigationBars["Geplante Aufgaben"].waitOrFail()
    button(startingWith: "Dependency updates").waitOrFail()

    app.terminate()
    launch(["-demoDevice", "0", "-demoDaemonLanguage", "ja", "-demoSheet", "editWorkspace"], reset: false)
    app.navigationBars["Arbeitsbereichseinstellungen"].waitOrFail()
  }

  @MainActor
  func testLanguagePickerInArabic() {
    launch(["-demoLanguage", "ar"] + largeTextArguments)
    openSettings(settings: "الإعدادات")
    enterGeneral("عام")
    let picker = languagePicker.waitOrFail()
    if checksLargeText { XCTAssertGreaterThan(picker.frame.height, 44) }
    expectLanguage("العربية")
    selectLanguage("English")
    app.navigationBars["General"].waitOrFail()
    expectLanguage("English")
  }

  @MainActor
  func testUnavailableAuthenticationDisablesTheLockSwitch() {
    launch(["-testAppLock", "unavailable"], demo: false)
    openSettings()
    tap("Security")
    let control = lockSwitch.waitOrFail()
    XCTAssertEqual(control.label, "App lock")
    XCTAssertFalse(control.isEnabled)
    text("Set a passcode on this device to lock the app.").waitOrFail()
    XCTAssertFalse(text(containing: "When enabled, verify your identity").exists)
  }

  @MainActor
  func testAppLockFooterStaysTheSameWhenToggledInSimplifiedChinese() {
    launch(["-testAppLock", "succeeded"], demo: false)
    openSettings()
    enterGeneral()
    selectLanguage("简体中文")
    leaveGeneral("通用", settings: "设置")
    tap("安全")
    if usesHomeColumns { homeTab("设置").waitOrFail() } else { expectHomeTabsCovered() }

    let control = lockSwitch.waitOrFail()
    let footer = text("开启后，每次打开应用或从后台返回时，都需要使用面容 ID、触控 ID 或设备密码验证身份。")
    XCTAssertEqual(control.label, "应用锁")
    XCTAssertEqual(control.value as? String, "0")
    footer.waitOrFail()
    toggleLock(to: "1")
    footer.waitOrFail()
    toggleLock(to: "0")
    footer.waitOrFail()
  }

  @MainActor
  func testLockCoversTheAppAfterLanguageChangeAndColdLaunch() {
    launch(["-testAppLock", "failed,succeeded"], demo: false)
    openSettings()
    tap("Security")
    toggleLock(to: "1")
    if !usesHomeColumns { app.navigationBars["Security"].buttons["Settings"].waitOrFail().tap() }
    tap("General")
    selectLanguage("Deutsch")
    app.navigationBars["Allgemein"].waitOrFail()

    XCUIDevice.shared.press(.home)
    XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10))
    app.activate()
    app.buttons["Entsperren"].waitOrFail()
    XCTAssertFalse(languagePicker.isHittable)
    app.buttons["Entsperren"].tap()
    app.navigationBars["Allgemein"].waitOrFail()

    app.terminate()
    launch(["-testAppLock", "failed,succeeded", "-demoDevice", "0", "-demoSheet", "editWorkspace"], reset: false)
    app.buttons["Entsperren"].waitOrFail()
    XCTAssertFalse(app.navigationBars["Arbeitsbereichseinstellungen"].isHittable)
    app.buttons["Entsperren"].tap()
    app.navigationBars["Arbeitsbereichseinstellungen"].waitOrFail()
    app.buttons["Abbrechen"].waitOrFail().tap()
    openSettings(settings: "Einstellungen")
    tap("Sicherheit")
    XCTAssertEqual(lockSwitch.waitOrFail().value as? String, "1")
    toggleLock(to: "0")

    app.terminate()
    launch(["-testAppLock", "failed"], demo: false, reset: false)
    openSettings(settings: "Einstellungen")
    tap("Sicherheit")
    XCTAssertEqual(lockSwitch.waitOrFail().value as? String, "0")
  }
}
