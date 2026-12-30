import UIKit
import XCTest

final class IPadLayoutUITests: UITestCase {
  @MainActor
  func testFirstSessionStaysBesideTheSidebarAcrossTabsAndRotation() throws {
    try startIPad(in: .portrait)
    launch(["-demoDevice", "0", "-demoSavedLaptop", "YES"])
    turnWindow(to: .portrait)
    try XCTSkipUnless(usesHomeColumns)

    let row = button(startingWith: "Review the iOS sidebar,").waitOrFail()
    row.tap()
    expectSessionBesideSidebar(row)

    homeTab("Devices").waitOrFail().tap()
    expectDeviceBesideSidebar()
    homeTab("Sessions").waitOrFail().tap()
    expectSessionBesideSidebar(row)

    for orientation: UIDeviceOrientation in [.landscapeLeft, .portrait] {
      turnWindow(to: orientation)
      expectSessionBesideSidebar(row)
      expectTabsAtWindowBottom()
      toggleSidebarAndRestore(row)
      expectSessionBesideSidebar(row)
    }
  }

  @MainActor
  func testSelectedSSHDeviceStaysUsableAfterRotationInBothDirections() throws {
    try startIPad(in: .landscapeLeft)
    launch(["-demoSavedLaptop", "YES"])
    turnWindow(to: .landscapeLeft)
    try XCTSkipUnless(usesHomeColumns)

    let laptop = app.descendants(matching: .any)["device-sidebar-laptop"].firstMatch.waitOrFail()
    laptop.tap()
    expectDeviceBesideSidebar()
    for orientation: UIDeviceOrientation in [.portrait, .landscapeLeft] {
      turnWindow(to: orientation)
      expectDeviceBesideSidebar()
      expectTabsAtWindowBottom()
      toggleSidebarAndRestore(laptop, onSessions: false)
      expectDeviceBesideSidebar()
    }
    homeTab("Settings").tap()
    app.navigationBars["General"].waitOrFail()
    homeTab("Devices").tap()
    expectDeviceBesideSidebar()
  }

  @MainActor
  func testPortraitFullScreenSessionCanOpenAndDismissAttachmentsWithOrWithoutEditorFocus() throws {
    try startIPad(in: .portrait)
    launchDetail(["-demoDevice", "0", "-demoContextEvents", "YES"])
    turnWindow(to: .portrait)
    try XCTSkipUnless(usesHomeColumns)

    let row = button(startingWith: "Review the iOS sidebar,").waitOrFail()
    tapSidebarButton(.hide)
    row.waitGone()
    sidebarButton(.show).waitOrFail()
    let editor = app.textViews["Message to the session"].waitOrFail()
    XCTAssertFalse(editor.hasKeyboardFocus)

    openAndDismissAttachments()
    editor.tap()
    eventually("The message editor should have keyboard focus") { editor.hasKeyboardFocus }
    openAndDismissAttachments()

    editor.tap()
    editor.typeText("Back to the draft")
    XCTAssertEqual(editor.value as? String, "Back to the draft")
    tapSidebarButton(.show)
    expectSessionBesideSidebar(row)
  }

  @MainActor
  private func startIPad(in orientation: UIDeviceOrientation) throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    let device = XCUIDevice.shared
    let original = device.orientation
    if original.isPortrait || original.isLandscape {
      addTeardownBlock { @MainActor in device.orientation = original }
    }
    device.orientation = orientation
  }

  @MainActor
  private func expectSessionBesideSidebar(_ row: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    let terminal = app.otherElements["Terminal input"].waitOrFail(file: file, line: line)
    let title = app.navigationBars.staticTexts["Review the iOS sidebar"].firstMatch
    expectBeside(row, detail: terminal, file: file, line: line)
    expectBeside(row, detail: title, file: file, line: line)
    XCTAssertTrue(button("Attach").waitOrFail(file: file, line: line).isHittable, file: file, line: line)
  }

  @MainActor
  private func expectDeviceBesideSidebar(file: StaticString = #filePath, line: UInt = #line) {
    let laptop = app.descendants(matching: .any)["device-sidebar-laptop"].firstMatch
    let host = field("Host").waitOrFail(file: file, line: line)
    XCTAssertEqual(host.value as? String, "127.0.0.1", file: file, line: line)
    expectBeside(laptop, detail: host, file: file, line: line)
  }

  @MainActor
  private func expectBeside(
    _ sidebar: XCUIElement, detail: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) {
    sidebar.waitOrFail(file: file, line: line)
    detail.waitOrFail(file: file, line: line)
    XCTAssertTrue(sidebar.isHittable, file: file, line: line)
    XCTAssertTrue(detail.isHittable, file: file, line: line)
    XCTAssertLessThanOrEqual(sidebar.frame.maxX, detail.frame.minX, file: file, line: line)
  }

  @MainActor
  private func expectTabsAtWindowBottom(file: StaticString = #filePath, line: UInt = #line) {
    expectHomeTabs(file: file, line: line)
    eventually("The tab bar should be centered at the new window's bottom", file: file, line: line) {
      let tabs = self.homeTabsFrame()
      let window = self.app.frame
      return abs(tabs.midX - window.midX) <= 3 && window.contains(tabs) && window.maxY - tabs.maxY <= 60
    }
  }

  @MainActor
  private func toggleSidebarAndRestore(
    _ row: XCUIElement, onSessions: Bool = true, file: StaticString = #filePath, line: UInt = #line
  ) {
    tapSidebarButton(.hide, onSessions: onSessions, file: file, line: line)
    row.waitGone(file: file, line: line)
    tapSidebarButton(.show, onSessions: onSessions, file: file, line: line)
    row.waitOrFail(file: file, line: line)
  }

  @MainActor
  private func openAndDismissAttachments(file: StaticString = #filePath, line: UInt = #line) {
    tap("Attach", file: file, line: line)
    let photos = button("Photo library")
    let files = button("Choose files")
    eventually("Both attachment choices should be reachable", file: file, line: line) {
      !photos.isOutOfReach && !files.isOutOfReach
    }
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.2)).tap()
    photos.waitGone(file: file, line: line)
    files.waitGone(file: file, line: line)
    XCTAssertTrue(button("Attach").waitOrFail(file: file, line: line).isHittable, file: file, line: line)
  }
}
