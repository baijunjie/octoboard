import XCTest
import notify

/// The device list and the screens of one device's connection.
final class DevicesUITests: UITestCase {
  @MainActor
  private var loading: XCUIElementQuery {
    app.descendants(matching: .any).matching(identifier: "loading-toast")
  }

  @MainActor
  private func expectLaptopLoading() {
    eventually("Expected one loading toast naming the laptop") {
      self.loading.count == 1 && self.loading.firstMatch.label.contains("MacBook Pro")
    }
  }

  @MainActor
  private func expectInitialConnection() {
    expectLaptopLoading()
    XCTAssertFalse(app.navigationBars["MacBook Pro"].exists)
    XCTAssertFalse(app.navigationBars.staticTexts["MacBook Pro"].exists)
    XCTAssertFalse(button("Remote devices").exists)
    XCTAssertEqual(try connectingTexts(in: app.snapshot()), [], "The page names the connection beside the toast")
    expectHomeTabs()
  }

  /// The texts under `element` that name a connection in progress, without those the loading toast is made of, which
  /// the element tree lists below the toast with no identifier of their own.
  @MainActor
  private func connectingTexts(in element: any XCUIElementSnapshot) -> [String] {
    if element.identifier == "loading-toast" { return [] }
    let own = element.elementType == .staticText && element.label.hasPrefix("Connecting to ") ? [element.label] : []
    return own + element.children.flatMap { connectingTexts(in: $0) }
  }

  @MainActor
  private func deviceRow(_ name: String) -> XCUIElement {
    usesHomeColumns ? button(name) : button(startingWith: name + ",")
  }

  @MainActor
  private func openDevice(_ id: String, name: String) {
    deviceRow(name).waitOrFail().tap()
    if usesHomeColumns {
      XCTAssertTrue(homeTab("Devices").isSelected)
      tap("device-open-" + id)
    }
  }

  @MainActor
  func testDeviceDetailOpensSessionsAcrossTheWholeStatusRow() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launch(["-demoSavedLaptop", "YES"])
    for fraction: CGFloat in [0.12, 0.25, 0.5, 0.92] {
      let row = button("device-open-laptop").waitOrFail()
      XCTAssertEqual(app.buttons.matching(identifier: "device-open-laptop").count, 1)
      // Connected, the state's line is one button that reads the state, then what it opens.
      XCTAssertEqual(row.label, "Connected, Sessions")
      XCTAssertGreaterThanOrEqual(row.frame.width, field("Host").waitOrFail().frame.width)
      row.coordinate(withNormalizedOffset: CGVector(dx: fraction, dy: 0.5)).tap()
      expectSessionList()
      homeTab("Devices").tap()
    }
  }

  @MainActor
  func testSidebarProtectsEditsAndOpensOnlyOnRequest() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launch(["-demoSavedLaptop", "YES"])
    let laptop = app.descendants(matching: .any)["device-sidebar-laptop"].firstMatch.waitOrFail()
    let server = app.descendants(matching: .any)["device-sidebar-server"].firstMatch.waitOrFail()
    let host = field("Host").waitOrFail()
    XCTAssertLessThanOrEqual(laptop.frame.maxX, host.frame.minX)
    XCTAssertEqual(host.value as? String, "127.0.0.1")
    replaceText(in: field("Name"), with: "Studio")
    tap("Save")
    app.navigationBars["Studio"].waitOrFail()
    replaceText(in: host, with: "pending.local")
    server.tap()
    let prompt = text("Discard changes").waitOrFail()
    // A regular-width popover uses an outside tap for its cancel action.
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.1)).tap()
    prompt.waitGone()
    XCTAssertEqual(host.value as? String, "pending.local")
    server.tap()
    prompt.waitOrFail()
    // The form's own Discard, in its bar behind the popover, has the same label.
    app.popovers.firstMatch.buttons["Discard"].firstMatch.waitOrFail().tap()
    host.waitGone()
    XCTAssertTrue(homeTab("Devices").isSelected)
    laptop.tap()
    XCTAssertEqual(host.waitOrFail().value as? String, "127.0.0.1")
    XCTAssertEqual(field("Name").value as? String, "Studio")
    tap("device-open-laptop")
    expectSessionList()
  }

  /// At the largest text sizes a compact row stacks its icon, name and status; all three start at the same edge.
  @MainActor
  func testStackedDeviceRowsStartTheirIconNameAndAddressAtOneEdge() throws {
    let largest = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
    for (language, rightToLeft) in [("en", false), ("ar", true)] {
      let locale = ["-AppleLanguages", "(\(language))", "-AppleLocale", language]
      launch(locale + largest + ["-demoConnection", "incompatible"])
      try XCTSkipIf(usesHomeColumns, "Stacked rows are the compact layout's")
      expectStackedEdges(of: "MacBook Pro", rightToLeft: rightToLeft, "Failed to connect, \(language)")
      app.terminate()
    }
    launch(largest + ["-demoSavedLaptop", "YES"])
    tap("device-actions-laptop")
    tap("Disconnect")
    eventually("Expected the laptop to be shown not connected") {
      self.deviceRow("MacBook Pro").label.contains("Not connected")
    }
    expectStackedEdges(of: "MacBook Pro", rightToLeft: false, "Not connected")
  }

  /// Checks that the first band of ink in a stacked row (its icon), the second (the name's first line) and the last
  /// (the address, the version or the failure) start within a few points of each other, at the left edge or, right to
  /// left, at the right.
  @MainActor
  private func expectStackedEdges(of name: String, rightToLeft: Bool, _ context: String) {
    // CONTAINS: right to left, the name in the row's label is isolated in its own direction.
    let row = app.buttons.matching(
      NSPredicate(format: "label CONTAINS %@ AND NOT identifier BEGINSWITH 'device-actions-'", name)
    )
    .firstMatch.waitOrFail()
    sleep(1)
    let image = row.screenshot().image
    guard let cg = image.cgImage else { return XCTFail("No screenshot of the row, \(context)") }
    let (width, height) = (cg.width, cg.height)
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    bytes.withUnsafeMutableBytes { buffer in
      let context = CGContext(
        data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      context?.draw(cg, in: CGRect(x: 0, y: 0, width: width, height: height))
    }
    func pixel(_ x: Int, _ y: Int) -> [Int] { (0..<3).map { Int(bytes[(y * width + x) * 4 + $0]) } }
    let background = pixel(rightToLeft ? 1 : width - 2, height / 2)
    func ink(_ x: Int, _ y: Int) -> Bool { zip(pixel(x, y), background).contains { abs($0 - $1) > 10 } }
    // The More button sits on the trailing side; leave its column out.
    let columns = rightToLeft ? Array((width / 4)..<width) : Array(0..<(width * 3 / 4))
    var bands: [[Int]] = []
    var current: [Int] = []
    for y in 0..<height {
      let edges = columns.filter { ink($0, y) }
      if let edge = rightToLeft ? edges.max() : edges.min() {
        current.append(edge)
      } else if !current.isEmpty {
        bands.append(current)
        current = []
      }
    }
    if !current.isEmpty { bands.append(current) }
    guard bands.count >= 3 else {
      return XCTFail("Expected an icon, a name and an address, \(context): \(bands.count)")
    }
    let scale = CGFloat(width) / row.frame.width
    let edge = { (band: [Int]) in CGFloat(rightToLeft ? band.max()! : band.min()!) / scale }
    let icon = edge(bands[0])
    XCTAssertEqual(edge(bands[1]), icon, accuracy: 5, "The name starts where the icon does, \(context)")
    XCTAssertEqual(
      edge(bands[bands.count - 1]), icon, accuracy: 5, "The last line starts where the icon does, \(context)")
  }

  @MainActor
  func testSidebarRowsNameTheirConnectionState() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launch(["-demoConnection", "incompatible"])
    let laptop = app.descendants(matching: .any)["device-sidebar-laptop"].firstMatch.waitOrFail()
    let server = app.descendants(matching: .any)["device-sidebar-server"].firstMatch.waitOrFail()
    // The row is named by the device and reads its state first, then its address and version; the leading glyph,
    // the row's only mark of the state, is not read on its own.
    XCTAssertEqual(laptop.label, "MacBook Pro")
    eventually("Expected the laptop's row to read Failed to connect") {
      (laptop.value as? String)?.hasPrefix("Failed to connect") == true
    }
    eventually("Expected the build server's row to read Connected and its version") {
      let value = server.value as? String ?? ""
      return value.hasPrefix("Connected, ") && value.contains("Version ")
    }
    // The detail names the state in a badge at the start of one line and what a tap does at its end: a button of a
    // touch target's height beside a badge that does nothing, or, connected, the whole line.
    laptop.tap()
    let badge = app.descendants(matching: .any)["device-status-laptop"].firstMatch
    eventually("Expected the laptop's detail to name the failure") { badge.label == "Failed to connect" }
    let retry = button("device-open-laptop").waitOrFail()
    XCTAssertEqual(retry.label, "Try again")
    XCTAssertGreaterThanOrEqual(retry.frame.height, 43.5)
    XCTAssertEqual(retry.frame.midY, badge.frame.midY, accuracy: 1)
    XCTAssertGreaterThan(retry.frame.minX, badge.frame.maxX)
    badge.tap()
    XCTAssertFalse(loading.firstMatch.waitForExistence(timeout: 2), "A tap on the badge retries nothing")
    XCTAssertFalse(app.alerts.firstMatch.exists)
    // Both lines are a touch target high, so the badge sits at the same height whatever the state.
    let badgeMid = badge.frame.midY
    server.tap()
    eventually("Expected the server's detail to offer Sessions") {
      self.button("device-open-server").label == "Connected, Sessions"
    }
    let serverBadge = app.descendants(matching: .any)["device-status-server"].firstMatch.waitOrFail()
    XCTAssertEqual(serverBadge.frame.midY, badgeMid, accuracy: 1)
    // The sidebar row has the compact row's More menu, without Edit: the detail edits in place.
    button("device-sidebar-actions-laptop").waitOrFail().tap()
    button("Accounts").waitOrFail()
    XCTAssertFalse(button("Edit").exists)
  }

  @MainActor
  func testDeviceActionsHaveASeparateCenteredTarget() {
    launch()
    if usesHomeColumns {
      let device = button("device-sidebar-laptop").waitOrFail()
      let actions = button("device-actions-laptop").waitOrFail()
      XCTAssertLessThanOrEqual(device.frame.maxX, actions.frame.minX)
      XCTAssertFalse(button("Disconnect").exists)
      actions.tap()
      button("Accounts").waitOrFail()
      button("Disconnect").waitOrFail()
      return
    }
    let device = button(startingWith: "MacBook Pro,").waitOrFail()
    let actions = button("device-actions-laptop").waitOrFail()
    XCTAssertGreaterThanOrEqual(actions.frame.width, 43.5)
    XCTAssertGreaterThanOrEqual(actions.frame.height, 43.5)
    XCTAssertEqual(actions.frame.midY, device.frame.midY, accuracy: 1)
    XCTAssertFalse(actions.frame.intersects(device.frame))
    XCTAssertFalse(button("Details").exists)
    XCTAssertFalse(button("Disconnect").exists)
    actions.tap()
    button("Accounts").waitOrFail()
    button("Disconnect").waitOrFail()
    XCTAssertFalse(button("Details").exists)
  }

  @MainActor
  func testRenameDirectDevice() {
    launch(["-demoSavedLaptop", "YES", "-demoDirectLaptop", "YES", "-demoLanguage", "zh-CN"], reset: false)
    let devices = homeTab("设备").waitOrFail()
    if !devices.isSelected { devices.tap() }

    let columns = usesHomeColumns
    let sidebar = app.descendants(matching: .any)["device-sidebar-laptop"].firstMatch
    func expectConnectedDevice(named name: String) {
      if columns {
        sidebar.waitOrFail()
        eventually("The sidebar should name the connected device \(name)") {
          sidebar.label == name && (sidebar.value as? String)?.contains("已连接") == true
        }
      } else {
        let row = button(startingWith: name).waitOrFail()
        eventually("The device \(name) should be connected") { row.label.contains("已连接") }
      }
    }

    func keepScreenshot(named name: String) {
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = name
      shot.lifetime = .keepAlways
      add(shot)
    }

    let original = "MacBook Pro"
    expectConnectedDevice(named: original)
    if columns {
      sidebar.tap()
    } else {
      tap("device-actions-laptop")
      let edit = showMenuItem("编辑")
      XCTAssertFalse(button("重命名").exists)
      keepScreenshot(named: "Direct device menu")
      edit.tap()
    }

    let title = columns ? original : "编辑远程设备"
    let bar = app.navigationBars[title].waitOrFail()
    let name = field("名称").waitOrFail()
    XCTAssertEqual(name.value as? String, original)
    XCTAssertEqual(name.placeholderValue, "输入设备名称")
    for label in ["主机", "SSH 端口", "用户"] {
      XCTAssertFalse(field(label).exists, "The Direct device editor should omit \(label)")
    }
    keepScreenshot(named: columns ? "Direct device detail" : "Direct device editor")

    let updated = "Editing Mac"
    replaceText(in: name, with: updated)
    tapSheetAction("保存", in: title)
    bar.waitGone()
    expectConnectedDevice(named: updated)

    if columns {
      app.navigationBars[updated].waitOrFail()
      XCTAssertEqual(name.value as? String, updated)
      tap("device-sidebar-actions-laptop")
      button("账户").waitOrFail()
      XCTAssertFalse(button("编辑").exists)
      XCTAssertFalse(button("重命名").exists)
    }
  }

  @MainActor
  func testColdLaunchConnectsTheLastSavedDeviceOnce() {
    launch(["-demoSavedLaptop", "YES", "-demoDevice", "0"])
    expectShown("Coordinate the iOS app")
    app.terminate()
    launch(demo: false, reset: false)
    let password = app.navigationBars["Enter password"].waitOrFail()
    XCTAssertFalse(loading.firstMatch.exists)
    password.buttons["Cancel"].tap()
    password.waitGone()
    XCTAssertTrue(homeTab("Devices").isSelected)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    XCUIDevice.shared.press(.home)
    app.activate()
    app.navigationBars["Remote devices"].waitOrFail()
    XCTAssertFalse(password.exists)
  }

  @MainActor
  func testSwitchesBetweenDevicesWithTheAppsOwnControls() {
    launch()
    if usesHomeColumns {
      openDevice("laptop", name: "MacBook Pro")
    } else {
      let laptop = app.buttons.matching(
        NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "MacBook Pro,", "Connected")
      ).firstMatch.waitOrFail()
      laptop.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
    }
    expectSessionList()
    expectShown("Coordinate the iOS app")
    homeTab("Devices").tap()
    openDevice("server", name: "Build server")
    expectSessionList()
    expectShown("Watch the deploy agents")
    XCTAssertEqual(shownWorkspace(), "Infrastructure")
    homeTab("Devices").tap()
    openDevice("laptop", name: "MacBook Pro")
    expectSessionList()
    expectShown("Coordinate the iOS app")
  }

  @MainActor
  func testFirstSnapshotReplacesConnectionProgressWithTheList() {
    launch(["-demoSnapshotDelay", "15", "-demoOpenDevice", "YES"])
    expectInitialConnection()
    let row = (usesHomeColumns ? button("device-progress-laptop") : button(startingWith: "MacBook Pro,")).waitOrFail()
    row.tap()
    app.alerts["Cancel connection?"].waitOrFail().buttons["Keep connecting"].tap()
    XCTAssertTrue(homeTab("Devices").isSelected)
    expectLaptopLoading()
    button("Switch workspace").waitOrFail(20)
    loading.firstMatch.waitGone()
    expectSessionList()
    expectShown("Coordinate the iOS app")
  }

  @MainActor
  func testSessionsBeforeTheFirstSnapshotKeepsTabsAndAllowsCancellation() {
    launch(["-demoDevice", "0", "-demoConnection", "connecting", "-demoSavedLaptop", "YES"])
    expectInitialConnection()
    XCTAssertTrue(homeTab("Sessions").isSelected)
    homeTab("Devices").tap()
    loading.firstMatch.waitGone()
    let row = usesHomeColumns ? button("device-progress-laptop") : button(startingWith: "MacBook Pro,")
    row.waitOrFail().tap()
    let alert = app.alerts["Cancel connection?"].waitOrFail()
    alert.buttons["Cancel connection"].tap()
    alert.waitGone()
    if usesHomeColumns {
      XCTAssertEqual(button("device-open-laptop").waitOrFail().label, "Connect")
      XCTAssertEqual(app.descendants(matching: .any)["device-status-laptop"].label, "Not connected")
    } else {
      XCTAssertTrue(button(startingWith: "MacBook Pro,").waitOrFail().label.contains("Not connected"))
    }
    XCTAssertFalse(loading.firstMatch.exists)
  }

  @MainActor
  func testSessionsRetryWaitsForTheFirstSnapshotWithoutAnExtraHeader() {
    launch(["-demoDevice", "0", "-demoConnection", "disconnected", "-demoSnapshotDelay", "10"])
    let retry = button("Try again").waitOrFail()
    XCTAssertFalse(loading.firstMatch.exists)
    retry.tap()
    expectInitialConnection()
    XCTAssertFalse(retry.exists)
    button("Switch workspace").waitOrFail(20)
    loading.firstMatch.waitGone()
    expectSessionList()
  }

  @MainActor
  func testIncompatibleSessionsStillShowsTheVersionsAndDevicesAction() {
    launch(["-demoDevice", "0", "-demoConnection", "incompatible"])
    text(containing: "0.9.0").waitOrFail()
    XCTAssertFalse(loading.firstMatch.exists)
    button("Remote devices").waitOrFail().tap()
    XCTAssertTrue(homeTab("Devices").waitOrFail().isSelected)
  }

  @MainActor
  func testScheduledTaskRunOpensItsSessionInTheSessionsTab() {
    launch(["-demoDevice", "0"])
    expectSessionList()
    let sessions = usesHomeColumns ? "Sessions, Waiting for you: 1" : "Sessions"
    XCTAssertEqual(try homeTabLabels(), ["Devices", sessions, "Scheduled tasks", "Settings"])
    homeTab("Scheduled tasks").tap()
    let title = app.navigationBars["Scheduled tasks"].waitOrFail()
    XCTAssertFalse(title.buttons["Close"].exists)
    button(startingWith: "Dependency updates").waitOrFail().tap()
    expectDetailTabs()
    tap("Run history")
    let run = button(startingWith: "Started ").waitOrFail()
    expectDetailTabs()
    run.tap()
    app.otherElements["Terminal input"].waitOrFail()
    expectDetailTabs()
    backToSessions()
    expectHomeTabs()
    expectShown("Review the iOS sidebar")
  }

  @MainActor
  func testTabsAndRepeatedOpensPreserveTheList() {
    launch(["-demoDevice", "0", "-demoSession", "s-sidebar"])
    expectSessionList()
    let row = button(startingWith: "Review the iOS sidebar,").waitOrFail()
    XCTAssertTrue(row.isSelected)
    row.tap()
    app.otherElements["Terminal input"].waitOrFail()
    expectDetailTabs()
    backToSessions()
    expectSessionList()
    homeTab("Settings").tap()
    XCTAssertTrue(homeTab("Settings").isSelected)
    homeTab("Sessions").tap()
    expectSessionList()
    homeTab("Devices").tap()
    openDevice("laptop", name: "MacBook Pro")
    expectSessionList()
    XCTAssertTrue(row.isSelected)
  }

  @MainActor
  func testWorkTabsOfferTheDeviceListWithoutAConnection() {
    launch(demo: false)
    for name in ["Sessions", "Scheduled tasks"] {
      homeTab(name).waitOrFail().tap()
      text("Connect a device first").waitOrFail()
      XCTAssertTrue(homeTab(name).isSelected)
      tap("Go to Devices")
      text("No devices yet").waitOrFail()
      XCTAssertTrue(homeTab("Devices").isSelected)
    }
  }

  @MainActor
  func testDisconnectingUsesAConnectedFallbackAndThenTheConnectionGuide() {
    launch(["-demoDevice", "0"])
    expectShown("Coordinate the iOS app")
    homeTab("Devices").tap()
    deviceRow("MacBook Pro").waitOrFail()
    tap("device-actions-laptop")
    tap("Disconnect")
    deviceRow("MacBook Pro").waitGone()
    deviceRow("Build server").waitOrFail()
    XCTAssertTrue(homeTab("Devices").isSelected)

    homeTab("Sessions").tap()
    expectShown("Watch the deploy agents")
    XCTAssertEqual(homeTab("Sessions").label, "Sessions")
    XCTAssertTrue(homeTab("Sessions").isSelected)
    homeTab("Devices").tap()
    tap("device-actions-server")
    tap("Disconnect")
    text("No devices yet").waitOrFail()

    for name in ["Sessions", "Scheduled tasks"] {
      homeTab(name).tap()
      text("Connect a device first").waitOrFail()
    }
  }

  @MainActor
  func testConnectedDeviceWithoutSessionsOffersWorkspaceManagement() {
    launch(["-demoDevice", "1", "-demoEmptyServer", "YES"])
    expectSessionList()
    XCTAssertFalse(text("Connect a device first").exists)
    expectSessionList()
    button("New hub session").waitOrFail()
  }

  @MainActor
  func testTappingTheDisconnectedDeviceRowOpensItsConnection() {
    launch(demo: false)
    addDevice("Local test", host: "127.0.0.1", port: "1")
    if usesHomeColumns {
      deviceRow("Local test").waitOrFail().tap()
      XCTAssertFalse(app.navigationBars["Enter password"].exists)
      let action = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'device-open-'")).firstMatch
      XCTAssertEqual(action.waitOrFail().label, "Connect")
      action.tap()
      cancelPassword()
      return
    }
    let row = button(startingWith: "Local test,").waitOrFail()
    XCTAssertTrue(row.label.contains("Not connected"))
    XCTAssertFalse(button("Connect").exists)
    row.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
    cancelPassword()
    XCTAssertTrue(homeTab("Devices").isSelected)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    row.waitOrFail()
  }

  @MainActor
  func testPasswordPromptHoldsItsFocusAndKeyboardInPortrait() throws {
    try checkPasswordPrompt(in: .portrait)
  }

  @MainActor
  func testPasswordPromptHoldsItsFocusAndKeyboardInLandscape() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    try checkPasswordPrompt(in: .landscapeLeft)
  }

  /// How long another field is given to bring up the software keyboard. Nothing says that none will come, as with a
  /// hardware keyboard, so the wait is as long as `eventually`'s: a slow machine must not pass for one without it.
  private static let dockedKeyboardWait: TimeInterval = 10

  /// Runs a saved device's sign-in up to its first question, which is asked before anything is sent to the host, and
  /// never submits it. The field must hold its focus, text and place while tapped. Where another field brings up the
  /// docked software keyboard, the prompt must bring it up and hold it too; elsewhere (a hardware keyboard, a floating
  /// one) that part is reported as skipped, after the rest has been checked.
  @MainActor
  private func checkPasswordPrompt(in orientation: UIDeviceOrientation) throws {
    XCUIDevice.shared.orientation = .portrait
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    launch(demo: false)
    addDevice("Local test", host: "127.0.0.1", port: "1")
    XCUIDevice.shared.orientation = orientation
    eventually("The window did not turn") {
      (self.app.frame.width > self.app.frame.height) == orientation.isLandscape
    }

    let keyboard = app.keyboards.firstMatch
    tap("Add remote device")
    tap("SSH link")
    app.navigationBars["Add remote device"].waitOrFail()
    // The device's page behind the sheet has fields of the same names, which cannot be tapped.
    let sheetField = { self.app.textFields.allElementsBoundByIndex.first { $0.isHittable } }
    eventually("The form has no field to tap") { sheetField() != nil }
    try XCTUnwrap(sheetField()).tap()
    let docked =
      keyboard.waitForExistence(timeout: Self.dockedKeyboardWait) && keyboard.frame.width >= app.frame.width - 1
    tapSheetAction("Cancel", in: "Add remote device")
    app.navigationBars["Add remote device"].waitGone()

    let connect =
      usesHomeColumns
      ? app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'device-open-'")).firstMatch
      : deviceRow("Local test")
    connect.waitOrFail().tap()
    app.navigationBars["Enter password"].waitOrFail()
    let password = app.secureTextFields["Password"].firstMatch.waitOrFail()
    eventually("The password field did not take focus as it was shown") { password.hasKeyboardFocus }
    if docked { keyboard.waitOrFail() }
    password.typeText("secret")
    eventually("The password field did not take the text typed") { (password.value as? String)?.count == 6 }
    let place = password.restingFrame()
    for _ in 0..<3 {
      password.tap()
      holds("The password field moved from \(place) after a tap") { abs(password.frame.minY - place.minY) <= 1 }
      XCTAssertTrue(password.hasKeyboardFocus, "A tap took the focus from the password field")
      guard docked else { continue }
      holds("The keyboard left the password field or covered it") {
        keyboard.exists && password.frame.maxY <= keyboard.frame.minY
      }
    }
    XCTAssertEqual((password.value as? String)?.count, 6, "The password prompt lost what was typed")
    cancelPassword()
    try XCTSkipUnless(docked, "Focus, text and place hold; no docked software keyboard here to check.")
  }

  /// The name of a sign-in field is a heading above its card, so it cannot be taken for the prompt inside the field.
  @MainActor
  private func expectHeading(_ name: String, above input: XCUIElement) {
    // The field's card reaches at least this far beyond its text, so a name inside the card would be nearer.
    let cardInset: CGFloat = 8
    let heading = text(name).waitOrFail()
    XCTAssertLessThanOrEqual(heading.frame.maxY, input.frame.minY - cardInset, "\(name) is not above its field's card")
    XCTAssertEqual(input.label, name)
  }

  @MainActor
  func testPasswordPromptNamesItsFieldAboveItAndRefusesAnEmptyOne() {
    launch(demo: false)
    addDevice("Local test", host: "127.0.0.1", port: "1")
    openSignIn(to: "Local test")
    let bar = app.navigationBars["Enter password"].waitOrFail()
    let password = app.secureTextFields["Password"].firstMatch.waitOrFail()
    eventually("The password field did not take focus as it was shown") { password.hasKeyboardFocus }
    expectHeading("Password", above: password)
    XCTAssertEqual(password.placeholderValue, "Password on the server")
    text("Sign in to \(isolated("Local test")) as \(isolated("dev")).").waitOrFail()

    bar.buttons["Connect"].tap()
    text("Enter the password.").waitOrFail()
    XCTAssertTrue(bar.exists)
    password.typeText("secret")
    text("Enter the password.").waitGone()
    expectHeading("Password", above: password)
    XCTAssertFalse((password.value as? String)?.contains("secret") ?? true)
    cancelPassword()
  }

  @MainActor
  func testPrivateKeyPromptNamesItsFieldsAboveThemAndRefusesAnEmptyKey() {
    launch(demo: false)
    addDevice("Local test", host: "127.0.0.1", port: "1", pastesKey: true)
    openSignIn(to: "Local test")
    let bar = app.navigationBars["Paste private key"].waitOrFail()
    let key = app.textViews["Private key"].firstMatch.waitOrFail()
    let passphrase = app.secureTextFields["Passphrase, if needed"].firstMatch.waitOrFail()
    // Both fields show whole as the sheet opens, with nothing scrolled, and swiping it down cancels.
    if !checksLargeText {
      let sheet = app.collectionViews.containing(.secureTextField, identifier: nil).firstMatch
      let shown = sheet.restingFrame().intersection(app.frame)
      XCTAssertTrue(shown.contains(key.frame), "\(key.frame) is cut off by \(shown)")
      XCTAssertTrue(shown.contains(passphrase.frame), "\(passphrase.frame) is cut off by \(shown)")
    }
    swipeSheetAway(bar)
    openSignIn(to: "Local test")
    bar.waitOrFail()
    expectHeading("Private key", above: key)
    text("Sign in to \(isolated("Local test")) as \(isolated("dev")).").waitOrFail()

    bar.buttons["Connect"].tap()
    text("Paste a private key.").waitOrFail()
    XCTAssertTrue(bar.exists)

    for _ in 0..<5 where !(passphrase.exists && passphrase.isHittable) { app.swipeUp(velocity: .slow) }
    expectHeading("Passphrase, if needed", above: passphrase)
    XCTAssertEqual(passphrase.placeholderValue, "Passphrase of the private key")
    type("secret", into: passphrase)
    XCTAssertFalse((passphrase.value as? String)?.contains("secret") ?? true)
    bar.buttons["Connect"].tap()
    text("Paste a private key.").waitOrFail()
    XCTAssertEqual((passphrase.value as? String)?.count, 6, "Connect with no key did not keep the passphrase")

    for _ in 0..<5 where !(key.exists && key.isHittable) { app.swipeDown(velocity: .slow) }
    type("not a key", into: key)
    text("Paste a private key.").waitGone()
    expectHeading("Private key", above: key)
    cancelSignIn("Paste private key")
  }

  /// iOS offers to save a text and a secure field that leave the screen filled, which the prompt says are never saved.
  ///
  /// The offer is told by its **Not Now**, so this proves something only where the system is in English and has password
  /// AutoFill on, as a new simulator does. Before concluding from a pass, run it on the same simulator with a prompt
  /// that keeps the passphrase as it closes: it has to fail there.
  @MainActor
  func testClosingAFilledPrivateKeyPromptBringsNoOfferToSaveIt() {
    launch(demo: false)
    addDevice("Local test", host: "127.0.0.1", port: "1", pastesKey: true)
    let bar = app.navigationBars["Paste private key"]
    var closings: [(name: String, close: @MainActor () -> Void)] = [
      ("Cancel", { bar.buttons["Cancel"].tap() }),
      ("Connect", { bar.buttons["Connect"].tap() }),
      ("a swipe down", { self.swipeSheetAway(bar) }),
      (
        "a swipe down after one let go early",
        {
          self.swipeSheetAndLetGo(bar)
          self.swipeSheetAway(bar)
        }
      ),
    ]
    if usesHomeColumns {
      // In landscape the sheet leaves room beside it, and a tap there dismisses it. Beside its bar no keyboard is up.
      XCUIDevice.shared.orientation = .landscapeLeft
      addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
      closings.append(
        (
          "a tap beside the sheet",
          {
            self.app.coordinate(withNormalizedOffset: .zero)
              .withOffset(CGVector(dx: bar.frame.minX / 2, dy: bar.frame.midY)).tap()
          }
        ))
    }
    for closing in closings {
      openSignIn(to: "Local test")
      bar.waitOrFail()
      type("not a key", into: app.textViews["Private key"].firstMatch.waitOrFail())
      let passphrase = app.secureTextFields["Passphrase, if needed"].firstMatch
      for _ in 0..<5 where !(passphrase.exists && passphrase.isHittable) { app.swipeUp(velocity: .slow) }
      type("secret", into: passphrase)
      closing.close()
      bar.waitGone()
      button("Not Now").staysAbsent("The system offered to save the key and passphrase after \(closing.name)")
      let failure = app.alerts.firstMatch
      if failure.exists { failure.buttons["OK"].tap() }
    }
  }

  @MainActor
  func testThePrivateKeyPromptKeepsWhatWasTypedThroughASwipeLetGoAndATurnOfTheScreen() {
    launch(demo: false)
    addDevice("Local test", host: "127.0.0.1", port: "1", pastesKey: true)
    openSignIn(to: "Local test")
    let bar = app.navigationBars["Paste private key"].waitOrFail()
    let key = app.textViews["Private key"].firstMatch.waitOrFail()
    let passphrase = app.secureTextFields["Passphrase, if needed"].firstMatch
    type("not a key", into: key)
    for _ in 0..<5 where !(passphrase.exists && passphrase.isHittable) { app.swipeUp(velocity: .slow) }
    type("secret", into: passphrase)
    func expectKept(_ after: String) {
      eventually("The passphrase was not kept after \(after)") { (passphrase.value as? String)?.count == 6 }
      XCTAssertEqual(key.value as? String, "not a key", "The key was not kept after \(after)")
    }

    swipeSheetAndLetGo(bar)
    expectKept("a swipe let go early")
    XCUIDevice.shared.orientation = .landscapeLeft
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    eventually("The screen did not turn") { self.app.frame.width > self.app.frame.height }
    XCUIDevice.shared.orientation = .portrait
    eventually("The screen did not turn back") { self.app.frame.width < self.app.frame.height }
    expectKept("turning the screen")
    XCUIDevice.shared.press(.home)
    XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10))
    app.activate()
    bar.waitOrFail()
    expectKept("a stay in the background")
    cancelSignIn("Paste private key")
  }

  /// Types `text` into the empty `input` and waits until it holds as much, which a secure field shows as dots.
  @MainActor
  private func type(_ text: String, into input: XCUIElement) {
    input.tap()
    input.typeText(text)
    eventually("The field did not take the text typed") { (input.value as? String)?.count == text.count }
  }

  /// Connects to the saved device `name`, which asks how to sign in.
  @MainActor
  private func openSignIn(to name: String) {
    deviceRow(name).waitOrFail().tap()
    if usesHomeColumns {
      app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'device-open-'")).firstMatch.waitOrFail().tap()
    }
  }

  @MainActor
  func testCancellingAnOpenStopsOnlyThatDeviceAndAllowsRetry() {
    launch(["-demoConnection", "connecting", "-demoSavedLaptop", "YES", "-demoOpenDevice", "YES"])
    expectLaptopLoading()
    if usesHomeColumns {
      let progress = button("device-progress-laptop").waitOrFail()
      progress.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
      let alert = app.alerts["Cancel connection?"].waitOrFail()
      alert.buttons["Keep connecting"].tap()
      alert.waitGone()
      expectLaptopLoading()
      progress.tap()
      alert.waitOrFail().buttons["Cancel connection"].tap()
      alert.waitGone()
      loading.firstMatch.waitGone()
      tap("device-open-laptop")
      cancelPassword()
      return
    }
    let laptop = button(startingWith: "MacBook Pro,").waitOrFail()
    XCTAssertTrue(homeTab("Devices").isSelected)
    let menu = button("device-actions-laptop").waitOrFail()
    XCTAssertEqual(laptop.frame.midY, menu.frame.midY, accuracy: 1)
    XCTAssertFalse(laptop.frame.intersects(menu.frame))
    XCTAssertFalse(button("Cancel connection").exists)
    laptop.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
    let alert = app.alerts["Cancel connection?"].waitOrFail()
    alert.buttons["Keep connecting"].tap()
    alert.waitGone()
    XCTAssertTrue(laptop.label.contains("Connecting"))
    laptop.tap()
    alert.waitOrFail().buttons["Cancel connection"].tap()
    alert.waitGone()
    loading.firstMatch.waitGone()
    XCTAssertTrue(laptop.waitOrFail().label.contains("Not connected"))
    XCTAssertTrue(button(startingWith: "Build server,").waitOrFail().label.contains("Connected"))
    XCTAssertFalse(app.alerts.firstMatch.exists)
    laptop.tap()
    cancelPassword()
  }

  @MainActor
  func testLeavingDevicesClearsLoadingWithoutStoppingTheLink() {
    launch(["-demoConnection", "connecting", "-demoOpenDevice", "YES"])
    expectLaptopLoading()
    homeTab("Settings").tap()
    loading.firstMatch.waitGone()
    homeTab("Devices").tap()
    if usesHomeColumns {
      XCTAssertEqual(button("device-progress-laptop").waitOrFail().label, "Cancel connection")
      let row = app.descendants(matching: .any)["device-sidebar-laptop"].firstMatch.waitOrFail()
      XCTAssertEqual(row.value as? String, "Connecting")
    } else {
      XCTAssertTrue(button(startingWith: "MacBook Pro,").waitOrFail().label.contains("Connecting"))
    }
    loading.firstMatch.staysAbsent("Background progress should stay in the device status")
  }

  @MainActor
  func testFailedOpenOffersRetryOnDevices() {
    launch(["-demoConnection", "disconnected", "-demoOpenDevice", "YES", "-demoSnapshotDelay", "10"])
    let alert = app.alerts["Could not sign in"].waitOrFail()
    XCTAssertTrue(
      alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Permission denied'")).firstMatch.exists)
    XCTAssertFalse(loading.firstMatch.exists)
    alert.buttons["Try again"].tap()
    expectLaptopLoading()
    button("Switch workspace").waitOrFail(20)
    loading.firstMatch.waitGone()
    expectShown("Coordinate the iOS app")
    XCTAssertTrue(homeTab("Sessions").isSelected)
  }

  @MainActor
  private func cancelPassword() { cancelSignIn("Enter password") }

  /// Closes the sign-in sheet titled `title`, which stops the attempt and leaves the devices shown.
  @MainActor
  private func cancelSignIn(_ title: String) {
    let prompt = app.navigationBars[title].waitOrFail()
    XCTAssertFalse(loading.firstMatch.exists)
    prompt.buttons["Cancel"].tap()
    prompt.waitGone()
    let devices = homeTab("Devices")
    eventually("The Devices tab is not shown as selected") {
      devices.exists && devices.isSelected && devices.isHittable
    }
    app.navigationBars["Remote devices"].waitOrFail()
    XCTAssertFalse(app.alerts.firstMatch.exists)
  }

  @MainActor
  func testRelaunchRestoresEachDevicesLastSession() {
    launch()
    openDevice("laptop", name: "MacBook Pro")
    expectShown("Coordinate the iOS app")
    button(startingWith: "Update the features page,").waitOrFail().tap()
    backToSessions()
    expectSessionList()
    expectShown("Update the features page")
    homeTab("Devices").tap()
    openDevice("server", name: "Build server")
    expectShown("Watch the deploy agents")
    button(startingWith: "Upgrade the runners,").waitOrFail().tap()
    backToSessions()
    expectSessionList()
    expectShown("Upgrade the runners")

    app.terminate()
    launch(reset: false)
    openDevice("laptop", name: "MacBook Pro")
    expectSessionList()
    expectShown("Update the features page")
    homeTab("Devices").tap()
    openDevice("server", name: "Build server")
    expectSessionList()
    expectShown("Upgrade the runners")
  }

  /// A device entered by hand is saved, edited and removed from the list's own form, swipe actions and confirmation.
  @MainActor
  func testAddsEditsAndRemovesADevice() {
    launch(demo: false)
    tap("Add remote device")
    tap("SSH link")
    app.navigationBars["Add remote device"].waitOrFail()
    expectHomeTabsCovered()
    let addHeader = connectionHeaderCell().frame
    let addName = field("Same as the host").waitOrFail().frame
    // Saving with nothing entered names what is missing.
    tap("Add")
    text("Enter the host.").waitOrFail()
    text("Enter a value.").waitOrFail()
    replaceText(in: field("Same as the host"), with: "Studio")
    replaceText(in: field("Host"), with: "studio.local")
    replaceText(in: field("User"), with: "dev")
    tap("Add")
    if usesHomeColumns {
      app.navigationBars["Studio"].waitOrFail()
      XCTAssertEqual(field("Host").value as? String, "studio.local")
      replaceText(in: field("Name"), with: "Studio Mac")
      tap("Save")
      openRemoval(of: "Studio Mac")
      frontButton("Remove").tap()
      text("No devices yet").waitOrFail()
      return
    }
    cancelPassword()
    let row = button(startingWith: "Studio,")
    row.waitOrFail()
    text("SSH · \(isolated("dev@studio.local"))").waitOrFail()
    expectHomeTabs()

    button(startingWith: "More actions").waitOrFail().tap()
    XCTAssertFalse(button("Accounts").waitOrFail().isEnabled)
    tap("Edit")
    app.navigationBars["Edit remote device"].waitOrFail()
    XCTAssertFalse(button("Import from Link").exists)
    expectHomeTabsCovered()
    let editHeader = connectionHeaderCell().frame
    let editName = field("Same as the host").waitOrFail().frame
    XCTAssertEqual(addHeader.height, editHeader.height, accuracy: 1)
    XCTAssertEqual(addName.minY - addHeader.maxY, editName.minY - editHeader.maxY, accuracy: 2)
    XCTAssertEqual(field("Host").value as? String, "studio.local")
    replaceText(in: field("Same as the host"), with: "Studio Mac")
    replaceText(in: field("SSH port"), with: "2222")
    tap("Save")
    button(startingWith: "Studio Mac,").waitOrFail()
    expectHomeTabs()

    openRemoval(of: "Studio Mac")
    frontButton("Remove").tap()
    button(startingWith: "Studio Mac,").waitGone()
  }

  @MainActor
  func testRemovalFollowsTheSelectedRowAndCanBeCancelled() {
    launch(demo: false)
    addDevice("Studio", host: "studio.local")
    addDevice("Build", host: "build.local")

    let studio = deviceRow("Studio").waitOrFail()
    let build = deviceRow("Build").waitOrFail()
    openRemoval(of: "Studio")
    XCTAssertTrue(studio.exists)
    XCTAssertTrue(build.exists)
    cancelRemoval()
    XCTAssertTrue(studio.exists)
    XCTAssertTrue(build.exists)

    let halfSeparation = (build.frame.midY - studio.frame.midY) / 2
    openRemoval(of: "Build")
    if UIDevice.current.userInterfaceIdiom == .pad {
      // The popover opens right under its own row, which spans the sidebar.
      let popover = app.popovers.firstMatch.waitOrFail().restingFrame()
      XCTAssertEqual(popover.minY, build.frame.maxY, accuracy: halfSeparation)
    }
    frontButton("Remove").tap()
    build.waitGone()
    studio.waitOrFail()

    openRemoval(of: "Studio")
    frontButton("Remove").tap()
    studio.waitGone()
    text("No devices yet").waitOrFail()
    button("Scan QR code").waitOrFail()
    button("Import from Link").waitOrFail()
    button("Add remote device").waitOrFail()
    XCTAssertFalse(button("SSH link").exists)
  }

  /// The More menu asks the swipe's question about its own device, and only the answer Remove takes that device away.
  @MainActor
  func testMoreMenuRemovesOnlyItsDeviceAfterConfirmation() {
    launch(demo: false)
    addDevice("Studio", host: "studio.local")
    addDevice("Build", host: "build.local")
    let studio = deviceRow("Studio").waitOrFail()
    let build = deviceRow("Build").waitOrFail()

    openRemovalFromMenu(of: "Build")
    cancelRemoval()
    XCTAssertTrue(studio.exists)
    XCTAssertTrue(build.exists)

    openRemovalFromMenu(of: "Studio")
    frontButton("Remove").tap()
    studio.waitGone()
    XCTAssertTrue(build.exists)

    openRemovalFromMenu(of: "Build")
    frontButton("Remove").tap()
    text("No devices yet").waitOrFail()
  }

  @MainActor
  func testMoreMenuConfirmsRemovalWithTheSidebarHidden() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launch(demo: false)
    try XCTSkipUnless(usesHomeColumns)
    addDevice("Studio", host: "studio.local")
    addDevice("Build", host: "build.local")
    // The device added last is the one shown.
    app.navigationBars["Build"].waitOrFail()
    tap("Hide Sidebar")
    deviceRow("Studio").waitGone()

    openRemovalFromMenu(of: "Build", selecting: false)
    cancelRemoval()
    app.navigationBars["Build"].waitOrFail()

    openRemovalFromMenu(of: "Build", selecting: false)
    frontButton("Remove").tap()
    app.navigationBars["Studio"].waitOrFail()
    text("Remove device").staysAbsent("The question came back for the next device")
    tap("Show Sidebar")
    deviceRow("Studio").waitOrFail()
    XCTAssertFalse(deviceRow("Build").exists)
  }

  /// A connected device that is not saved has nothing to remove.
  @MainActor
  func testMoreMenuOffersRemovalOnlyForASavedDevice() {
    launch(["-demoSavedLaptop", "YES"])
    for (id, name, saved) in [("laptop", "MacBook Pro", true), ("server", "Build server", false)] {
      if usesHomeColumns { deviceRow(name).waitOrFail().tap() }
      button("device-actions-" + id).waitOrFail().tap()
      button("Accounts").waitOrFail()
      XCTAssertEqual(button("Remove").exists, saved, name)
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
      button("Accounts").waitGone()
    }
  }

  /// Settings in a device's menu (a row's on iPhone, the detail's on iPad) says where the device's own settings are
  /// changed, and is offered whether or not the device is connected.
  @MainActor
  func testDeviceMenuExplainsWhereTheDevicesSettingsAreChanged() {
    for connection in ["connected", "disconnected"] {
      launch(connection == "connected" ? [] : ["-demoConnection", connection])
      if connection == "disconnected" {
        eventually("Expected the laptop to fail to connect") {
          // The phone's row reads the state in its label, the sidebar's in its value.
          self.app.buttons.matching(NSPredicate(format: "label CONTAINS 'Failed to connect'")).firstMatch.exists
            || self.app.descendants(matching: .any).matching(
              NSPredicate(format: "identifier == 'device-sidebar-laptop' AND value BEGINSWITH 'Failed to connect'")
            ).firstMatch.exists
        }
      }
      button("device-actions-laptop").waitOrFail().tap()
      XCTAssertEqual(button("Accounts").waitOrFail().isEnabled, connection == "connected", connection)
      let settings = button("device-settings").waitOrFail()
      XCTAssertTrue(settings.isEnabled, connection)
      settings.tap()
      let alert = app.alerts["Device settings"].waitOrFail()
      let message = alert.staticTexts.matching(
        NSPredicate(format: "label CONTAINS %@", "cannot be changed in this app")
      ).firstMatch.waitOrFail().label
      XCTAssertTrue(message.contains("MacBook Pro"), message)
      XCTAssertTrue(message.contains("have an agent change them"), message)
      for section in ["Agent behavior", "Agent accounts", "Trusted folders", "Access"] {
        XCTAssertTrue(message.contains(section), "\(section) in \(message)")
      }
      alert.buttons["OK"].tap()
      alert.waitGone()
      app.terminate()
    }
  }

  @MainActor
  func testEmptySidebarOffersTheAddMenuBesideItsTitle() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launch(demo: false)
    try XCTSkipUnless(usesHomeColumns)
    text("No devices yet").waitOrFail()
    button("Scan QR code").waitOrFail()
    button("Import from Link").waitOrFail()
    button("Add remote device").waitOrFail()
    XCTAssertFalse(button("SSH link").exists)
    // The sidebar starts hidden while it has no device to list.
    tap("Show Sidebar")
    tap("Add remote device")
    frontButton("Scan QR code").waitOrFail()
    frontButton("Import from Link").waitOrFail()
    frontButton("SSH link").tap()
    app.navigationBars["Add remote device"].waitOrFail()
    tap("Cancel")
    text("No devices yet").waitOrFail()
  }

  @MainActor
  func testLinkPasteTracksTextAvailabilityInBothForms() {
    let arguments = [
      "-demoClipboard", "YES", "-demoStill", "YES", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL",
    ]
    launch(arguments + ["-demoDevice", "0", "-demoSheet", "newSession"])
    let name = app.textFields["Name prefix"].waitOrFail()
    let standard = app.cells.containing(
      NSPredicate(format: "identifier == %@ AND label == %@", name.identifier, name.label)
    )
    .firstMatch.waitOrFail().frame.height
    app.terminate()
    for ssh in [false, true] {
      launch(arguments)
      tap("Add remote device")
      if ssh { tap("SSH link") }
      frontButton("Import from Link").tap()
      let paste = app.buttons["link-paste"].firstMatch.waitOrFail()
      eventually("Text should enable Paste") { paste.isEnabled }
      let row = app.cells.containing(.button, identifier: "link-paste").firstMatch.waitOrFail()
      XCTAssertEqual(row.frame.height, standard, accuracy: 0.5)
      XCTAssertGreaterThanOrEqual(paste.frame.width, 44)
      XCTAssertGreaterThanOrEqual(paste.frame.height, 44)
      for content in ["empty", "image"] {
        notify_post("dev.octoboard.demo.clipboard.\(content)")
        eventually("Paste should be disabled for \(content)") { !paste.isEnabled }
        notify_post("dev.octoboard.demo.clipboard.link")
        eventually("A new link should enable Paste") { paste.isEnabled }
      }
      XCTAssertFalse(button("Continue").isEnabled)
      paste.tap()
      tap("Continue")
      app.navigationBars["Add remote device"].waitOrFail()
      XCTAssertEqual(field("Host").value as? String, "build.invalid")
      app.terminate()
    }
  }

  @MainActor
  func testBadPairingLinkStaysEditableInTheSheet() {
    launch(demo: false)
    frontButton("Import from Link").tap()
    let input = app.secureTextFields.firstMatch.waitOrFail()
    input.tap()
    let paste = app.buttons["link-paste"].firstMatch.waitOrFail()
    XCTAssertEqual(paste.label, "Paste")
    XCTAssertGreaterThanOrEqual(paste.frame.width, 44)
    XCTAssertGreaterThanOrEqual(paste.frame.height, 44)
    input.typeText("   ")
    XCTAssertFalse(button("Continue").isEnabled)
    input.typeText("invalid")
    XCTAssertEqual(input.label, "Connection details")
    tap("Continue")
    text("Invalid pairing link").waitOrFail()
    XCTAssertTrue(input.exists)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    XCTAssertTrue(button("Continue").isEnabled)
    tap("Cancel")
  }

  @MainActor
  func testImportFromTheEmptyListAcceptsSSHWithoutConnecting() {
    launch(demo: false)
    frontButton("Import from Link").tap()
    let input = app.secureTextFields.firstMatch.waitOrFail()
    input.tap()
    input.typeText("  octoboard+ssh://dev@studio.invalid:2222?name=Studio  ")
    tap("Continue")
    app.navigationBars["Add remote device"].waitOrFail()
    XCTAssertEqual(field("Host").value as? String, "studio.invalid")
    XCTAssertEqual(field("SSH port").value as? String, "2222")
    tap("Cancel")
  }

  @MainActor
  func testEmptyCompactListKeepsItsActionsInThePage() throws {
    launch(demo: false)
    try XCTSkipIf(usesHomeColumns)
    text("No devices yet").waitOrFail()
    button("Scan QR code").waitOrFail()
    button("Import from Link").waitOrFail()
    button("Add remote device").waitOrFail()
    XCTAssertFalse(button("SSH link").exists)
    tap("Add remote device")
    frontButton("Scan QR code").waitOrFail()
    frontButton("Import from Link").waitOrFail()
    frontButton("SSH link").waitOrFail()
  }

  @MainActor
  private func addDevice(_ name: String, host: String, port: String? = nil, pastesKey: Bool = false) {
    tap("Add remote device")
    tap("SSH link")
    app.navigationBars["Add remote device"].waitOrFail()
    if pastesKey {
      // Before any field is typed in: with the keyboard up on an iPad, the tap only puts it away.
      let method = button("Private key text")
      for _ in 0..<5 where !(method.exists && method.isHittable) { app.swipeUp(velocity: .slow) }
      method.tap()
      eventually("The private key method is not selected") { method.isSelected }
    }
    replaceText(in: field("Same as the host"), with: name)
    replaceText(in: field("Host"), with: host)
    replaceText(in: field("User"), with: "dev")
    if let port { replaceText(in: field("SSH port"), with: port) }
    tapSheetAction("Add", in: "Add remote device")
    if !usesHomeColumns { cancelSignIn(pastesKey ? "Paste private key" : "Enter password") }
    deviceRow(name).waitOrFail()
  }

  @MainActor
  private func openRemoval(of name: String) {
    deviceRow(name).waitOrFail().swipeLeft()
    tap("Remove")
    expectRemovalQuestion(about: name)
  }

  /// Opens the question from the device's More menu: its row's in compact layouts, the detail's in iPad columns.
  @MainActor
  private func openRemovalFromMenu(of name: String, selecting: Bool = true) {
    if usesHomeColumns {
      if selecting { deviceRow(name).waitOrFail().tap() }
      app.navigationBars[name].waitOrFail()
    }
    tap("More actions, " + isolated(name))
    tap("Remove")
    expectRemovalQuestion(about: name)
  }

  @MainActor
  private func cancelRemoval() {
    let cancel = button("Cancel")
    if cancel.exists {
      cancel.tap()
    } else {
      // A regular-width confirmation is a popover, dismissed by tapping outside it.
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
    }
    text("Remove device").waitGone()
  }

  @MainActor
  private func expectRemovalQuestion(about name: String) {
    text("Remove device").waitOrFail()
    let message =
      "\(isolated(name)) will be removed from the device list on this device. "
      + "This will not stop Octoboard on the remote computer."
    text(message).waitOrFail()
  }

  @MainActor
  func testConnectionHeaderActionIsCompactAndCanBeCancelled() {
    launch(demo: false)
    tap("Add remote device")
    tap("SSH link")
    app.navigationBars["Add remote device"].waitOrFail()
    let header = connectionHeading().frame
    let importLink = frontButton("Import from Link").waitOrFail()
    XCTAssertLessThan(frontButton("Scan QR code").frame.maxY, header.minY)
    XCTAssertLessThan(importLink.frame.maxY, header.minY)
    XCTAssertGreaterThanOrEqual(importLink.frame.height, 44)
    importLink.tap()
    let sheet = app.navigationBars["Import from Link"].waitOrFail()
    frontButton("Cancel").tap()
    sheet.waitGone()
    app.navigationBars["Add remote device"].waitOrFail()
    XCTAssertEqual(field("SSH port").value as? String, "22")
  }

  @MainActor
  func testConnectionHeaderActionFitsAtAccessibilityTextSize() throws {
    try requireLargeText()
    launch(largeTextArguments, demo: false)
    tap("Add remote device")
    tap("SSH link")
    let header = connectionHeading().frame
    let importLink = frontButton("Import from Link").waitOrFail()
    XCTAssertLessThan(importLink.frame.maxY, header.minY)
    XCTAssertTrue(importLink.isHittable)
    importLink.tap()
    app.navigationBars["Import from Link"].waitOrFail()
  }

  @MainActor
  func testConnectionHeaderActionMirrorsInArabic() {
    launch(["-AppleLanguages", "(ar)", "-AppleLocale", "ar"], demo: false)
    tap("إضافة جهاز بعيد")
    tap("رابط SSH")
    app.navigationBars["إضافة جهاز بعيد"].waitOrFail()
    let actionTitle = "استيراد من رابط"
    let importLink = frontButton(actionTitle).waitOrFail()
    XCTAssertLessThan(importLink.frame.maxY, text("الاتصال").waitOrFail().frame.minY)
    importLink.tap()
    app.navigationBars[actionTitle].waitOrFail()
    let paste = app.buttons["link-paste"].firstMatch.waitOrFail()
    XCTAssertLessThan(paste.frame.midX, app.frame.midX)
  }

  @MainActor
  private func connectionHeading() -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Connection")).firstMatch.waitOrFail()
  }

  @MainActor
  private func connectionHeaderCell() -> XCUIElement {
    app.cells.containing(.staticText, identifier: "Connection").firstMatch.waitOrFail()
  }

  @MainActor
  func testSSHLinkOffersScanningAndPaste() {
    launch(demo: false)
    tap("Add remote device")
    tap("SSH link")
    frontButton("Scan QR code").tap()
    text("QR scanning is not available").waitOrFail()
    app.buttons["scanner-fallback"].firstMatch.waitOrFail().tap()
    app.navigationBars["Import from Link"].waitOrFail()
    let details = field("Connection details").waitOrFail()
    XCTAssertFalse(button("Continue").isEnabled)
    app.buttons["link-paste"].firstMatch.waitOrFail()
    replaceText(in: details, with: "octoboard+ssh://ops@build.example:2200?name=Build")
    tap("Continue")
    app.navigationBars["Add remote device"].waitOrFail()
    XCTAssertEqual(field("Host").value as? String, "build.example")
    XCTAssertEqual(field("SSH port").value as? String, "2200")
    XCTAssertEqual(field("User").value as? String, "ops")
  }

  /// Without a camera the scanner offers manual entry; pasted details fill the form,
  /// and text that is not a connection link is refused with a message.
  @MainActor
  func testScannerFallsBackToManualEntry() {
    launch(demo: false)
    tap("Scan QR code")
    text("QR scanning is not available").waitOrFail()
    expectHomeTabsCovered()
    frontButton("SSH link").tap()
    app.navigationBars["Add remote device"].waitOrFail()
    frontButton("Import from Link").tap()
    app.navigationBars["Import from Link"].waitOrFail()
    expectHomeTabsCovered()
    // The details field belongs to the top sheet.
    let details = field("Connection details")
    replaceText(in: details, with: "not a link")
    tap("Continue")
    text(containing: "These are not connection details.").waitOrFail()
    replaceText(in: details, with: "octoboard+ssh://dev@studio.local:2222?name=Studio")
    tap("Continue")
    app.navigationBars["Add remote device"].waitOrFail()
    XCTAssertEqual(field("Host").value as? String, "studio.local")
    XCTAssertEqual(field("SSH port").value as? String, "2222")
    XCTAssertEqual(field("User").value as? String, "dev")
    tap("Cancel")

    expectHomeTabs()

    // The empty list's own button this time.
    tap("Scan QR code")
    text("QR scanning is not available").waitOrFail()
    frontButton("SSH link").tap()
    app.navigationBars["Add remote device"].waitOrFail()
    XCTAssertEqual(field("SSH port").value as? String, "22")
    tap("Cancel")
  }

  /// The row explains the failure and retry opens the device view when the next connection succeeds.
  @MainActor
  func testDetailsShowTheConnectionFailure() {
    launch(["-demoConnection", "disconnected"])
    if usesHomeColumns {
      tap("Could not sign in")
      app.alerts["Could not sign in"].waitOrFail().buttons["OK"].tap()
      XCTAssertTrue(homeTab("Devices").isSelected)
      button("device-open-laptop").waitOrFail().coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
      expectShown("Coordinate the iOS app")
      return
    }
    let reason = text("Could not sign in").waitOrFail()
    let device = button(startingWith: "MacBook Pro,").waitOrFail()
    let menu = button("device-actions-laptop").waitOrFail()
    XCTAssertEqual(menu.frame.midY, device.frame.midY, accuracy: 1)
    let details = button("Details").waitOrFail()
    XCTAssertGreaterThanOrEqual(details.frame.width, 43.5)
    XCTAssertGreaterThanOrEqual(details.frame.height, 43.5)
    // The reason wraps where the row is narrow; Details stays centered on its first line.
    let firstLine = UIFont.preferredFont(forTextStyle: .caption1).lineHeight
    XCTAssertEqual(details.frame.midY, reason.frame.minY + firstLine / 2, accuracy: 1)
    XCTAssertEqual(details.frame.minX - reason.frame.maxX, 4, accuracy: 1)
    XCTAssertLessThan(details.frame.maxX, menu.frame.minX)
    details.tap()
    let alert = app.alerts["Could not sign in"]
    alert.waitOrFail()
    XCTAssertTrue(
      alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'did not accept the sign-in'")).firstMatch.exists)
    alert.buttons["OK"].tap()
    alert.waitGone()
    XCTAssertTrue(homeTab("Devices").isSelected)
    device.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
    expectShown("Coordinate the iOS app")
    XCTAssertTrue(homeTab("Sessions").isSelected)
  }

  /// A daemon of another protocol generation is named in the row and explained when opened.
  @MainActor
  func testGenerationMismatchIsShown() {
    launch(["-demoConnection", "incompatible"])
    if usesHomeColumns {
      tap("Versions do not match")
    } else {
      text("Versions do not match").waitOrFail()
      button("Details").waitOrFail()
      button(startingWith: "MacBook Pro,").tap()
    }
    let alert = app.alerts["Versions do not match"].waitOrFail()
    XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS '0.9.0'")).firstMatch.exists)
    alert.buttons["OK"].tap()
    XCTAssertTrue(homeTab("Devices").isSelected)
  }
}
