import XCTest

final class ViewerLayoutUITests: UITestCase {
  @MainActor
  func testSwitchingBetweenUnifiedAndSplitDiffs() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launchDetail([
      "-demoDevice", "0", "-demoLanguage", "zh-CN", "-demoPanel", "files", "-demoFilesMode", "git",
      "-demoOpenChange", "5", "-files.diffWrap", "YES", "-demoSavedLaptop", "YES",
    ])

    button("显示整个文件").waitOrFail(100)
    let showSplit = "显示并排差异"
    let showUnified = "显示统一差异"
    let enableWrap = "开启自动换行"
    let disableWrap = "取消自动换行"

    tap("change-more")
    _ = showMenuItem(showSplit).restingFrame()
    XCTAssertFalse(showMenuItem(disableWrap).isSelected)
    capture("unified-diff-menu-zh-CN")
    tapMenuItem(disableWrap)
    button(disableWrap).waitGone()

    tap("change-more")
    XCTAssertFalse(showMenuItem(enableWrap).isSelected)
    tapMenuItem(showSplit)
    button(showSplit).waitGone()

    tap("change-more")
    _ = showMenuItem(showUnified).restingFrame()
    XCTAssertFalse(showMenuItem(enableWrap).isSelected)
    capture("split-diff-menu-zh-CN")
    tapMenuItem(enableWrap)
    button(enableWrap).waitGone()

    tap("change-more")
    XCTAssertFalse(showMenuItem(disableWrap).isSelected)
    tapMenuItem(showUnified)
    button(showUnified).waitGone()

    tap("change-more")
    showMenuItem(showSplit)
    XCTAssertFalse(showMenuItem(disableWrap).isSelected)
  }

  @MainActor
  func testImageChangeOffersOpenFileWithoutTextActions() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    launchDetail([
      "-demoDevice", "0", "-demoLanguage", "zh-CN", "-demoPanel", "files", "-demoFilesMode", "git",
      "-demoOpenChange", "1", "-demoSavedLaptop", "YES",
    ])

    text("更改后").waitOrFail(100)
    app.navigationBars["logo.png"].waitOrFail()
    tap("change-more")
    showMenuItem("打开文件")
    for action in ["开启自动换行", "取消自动换行", "显示统一差异", "显示并排差异"] {
      XCTAssertFalse(button(action).exists, "\(action) should be absent from an image change")
    }
  }

  @MainActor
  private func capture(_ name: String) {
    let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    screenshot.name = name
    screenshot.lifetime = .keepAlways
    add(screenshot)
  }
}
