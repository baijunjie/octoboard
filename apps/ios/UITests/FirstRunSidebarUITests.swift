import XCTest

/// The iPad's columns before the first device: Devices shows its empty state alone, in the middle of the window.
final class FirstRunSidebarUITests: UITestCase {
  private static let chinese = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]

  @MainActor
  func testAFreshInstallCentersItsEmptyStateInChinese() throws {
    try inBothOrientations { orientation in
      // A reset takes effect after the first frame. The launch after it starts without a device.
      launch(demo: false)
      try XCTSkipUnless(usesHomeColumns)
      text("No devices yet").waitOrFail()
      app.terminate()
      launch(Self.chinese, demo: false, reset: false)
      let title = text("还没有设备").waitOrFail()
      turnWindow(to: orientation == "landscape" ? .landscapeLeft : .portrait)
      let add = app.navigationBars.buttons["添加远程设备"].firstMatch
      eventually("The detail toolbar should offer Add, \(orientation)") {
        add.exists && add.isHittable && add.frame.midX > self.app.frame.midX
      }
      for part in [title, button("扫描二维码"), button("从链接导入")] {
        XCTAssertEqual(part.waitOrFail().frame.midX, app.frame.midX, accuracy: 2, orientation)
        XCTAssertTrue(part.isHittable || part.elementType == .staticText, orientation)
      }
      XCTAssertLessThan(button("从链接导入").frame.maxY, homeTab("设备").waitOrFail().frame.minY, orientation)
      keepScreenshot("first-run-hidden-\(orientation)")

      // The system words its toggle itself. Exclude the Add action in the detail toolbar.
      let toggle = app.navigationBars.buttons.allElementsBoundByIndex.first { $0.isHittable && $0.label != add.label }
      try XCTUnwrap(toggle, "No sidebar toggle, \(orientation)").tap()
      eventually("The sidebar should show, \(orientation)") {
        add.exists && add.isHittable && add.frame.midX < self.app.frame.midX
      }
      _ = title.restingFrame()
      keepScreenshot("first-run-shown-\(orientation)")

      if orientation == "landscape" {
        text("添加设备以连接另一台电脑。").waitOrFail()

        homeTab("定时任务").waitOrFail().tap()
        let tasksTitle = text("请先连接设备").waitOrFail()
        text("前往“设备”选择已有设备或添加新设备。").waitOrFail()
        _ = tasksTitle.restingFrame()
        keepScreenshot("first-run-scheduled-tasks-landscape")
      }
    }
  }

  @MainActor
  func testASavedDeviceKeepsTheSidebarShownInChinese() throws {
    try inBothOrientations { orientation in
      // A device given at launch is saved after the first frame. The launch after it starts with the device.
      launch(["-addDevice", "octoboard+ssh://dev@studio.invalid?name=Studio"], demo: false)
      try XCTSkipUnless(usesHomeColumns)
      app.navigationBars["Studio"].waitOrFail()
      app.terminate()
      launch(Self.chinese, demo: false, reset: false)
      app.navigationBars["Studio"].waitOrFail()
      let row = button("Studio").waitOrFail()
      holds("The sidebar should stay shown, \(orientation)") { row.isHittable }
      keepScreenshot("saved-device-\(orientation)")
    }
  }

  /// The detail toolbar adds the device, and the sidebar then comes in to list it.
  @MainActor
  func testTheFirstDeviceIsAddedWithTheSidebarHidden() throws {
    try launchWithoutDevices()
    button("Show Sidebar").waitOrFail()
    addDevice()
    app.navigationBars["Studio"].waitOrFail()
    button("Hide Sidebar").waitOrFail()
    let row = button("Studio").waitOrFail()
    eventually("The sidebar should list the first device") { row.isHittable }
    holds("The sidebar should stay shown") { row.isHittable }
  }

  /// Turning the iPad lays the split out again, which is no choice: the first device still brings the sidebar in.
  @MainActor
  func testTurningTheIPadKeepsTheEmptyStateCentered() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer { device.orientation = original }
    device.orientation = .portrait
    try launchWithoutDevices()
    let title = text("No devices yet")
    for orientation in [UIDeviceOrientation.landscapeLeft, .portrait] {
      device.orientation = orientation
      eventually("The window did not turn") {
        (self.app.frame.width > self.app.frame.height) == orientation.isLandscape
      }
      button("Show Sidebar").waitOrFail()
      button("Hide Sidebar").staysAbsent("Turning should not show the sidebar")
      XCTAssertEqual(title.restingFrame().midX, app.frame.midX, accuracy: 2)
    }
    addDevice()
    let row = button("Studio").waitOrFail()
    eventually("The sidebar should list the first device") { row.isHittable }
    holds("The sidebar should stay shown") { row.isHittable }
  }

  @MainActor
  func testAChosenSidebarStaysAsItIsWhenTheFirstDeviceIsAdded() throws {
    try launchWithoutDevices()
    tap("Show Sidebar")
    tap("Hide Sidebar")
    button("Show Sidebar").waitOrFail()
    addDevice()
    app.navigationBars["Studio"].waitOrFail()
    button("Hide Sidebar").staysAbsent("The first device should not undo the choice")
    button("Show Sidebar").waitOrFail()
  }

  /// Settings has sections to list without a device, and only using the toggle makes a choice for every tab.
  @MainActor
  func testSettingsShowsItsSectionsUntilTheSidebarIsHidden() throws {
    try launchWithoutDevices()
    button("Show Sidebar").waitOrFail()
    homeTab("Settings").waitOrFail().tap()
    tap("Appearance")
    app.navigationBars["Appearance"].waitOrFail()
    homeTab("Devices").tap()
    text("No devices yet").waitOrFail()
    button("Show Sidebar").waitOrFail()
    button("Hide Sidebar").staysAbsent("Opening Settings should not show the sidebar of Devices")

    tap("Show Sidebar")
    homeTab("Settings").tap()
    tap("Hide Sidebar")
    homeTab("Devices").tap()
    text("No devices yet").waitOrFail()
    button("Show Sidebar").waitOrFail()
    homeTab("Settings").tap()
    button("Show Sidebar").waitOrFail()
    button("Hide Sidebar").staysAbsent("Settings should follow the choice")
  }

  @MainActor
  private func launchWithoutDevices() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launch(demo: false)
    try XCTSkipUnless(usesHomeColumns)
    text("No devices yet").waitOrFail()
  }

  /// Saves a device through the form, which the iPad's columns do not connect by themselves.
  @MainActor
  private func addDevice() {
    tap("Add remote device")
    tap("SSH link")
    app.navigationBars["Add remote device"].waitOrFail()
    replaceText(in: field("Same as the host"), with: "Studio")
    replaceText(in: field("Host"), with: "studio.local")
    replaceText(in: field("User"), with: "dev")
    tapSheetAction("Add", in: "Add remote device")
    app.navigationBars["Add remote device"].waitGone()
  }

  @MainActor
  private func inBothOrientations(_ check: @MainActor (String) throws -> Void) throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    defer {
      if original.isPortrait || original.isLandscape { device.orientation = original }
    }
    for (orientation, name) in [(UIDeviceOrientation.portrait, "portrait"), (.landscapeLeft, "landscape")] {
      device.orientation = orientation
      try check(name)
    }
  }

  /// Keeps what the screen shows in the result bundle.
  @MainActor
  private func keepScreenshot(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }
}
