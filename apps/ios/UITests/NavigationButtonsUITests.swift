import XCTest

/// Close and Back keep the system's own color under a purple accent, while the actions beside them take the accent.
/// Run on an iPhone and on an iPad, in light and dark appearance, and compare the attached screenshots.
final class NavigationButtonsUITests: UITestCase {
  private static let purple = ["-demoDevice", "0", "-demoAccent", "purple"]

  @MainActor
  func testAViewersCloseKeepsTheSystemColor() throws {
    launchDetail(Self.purple + ["-demoPanel", "files", "-demoFilesMode", "git", "-demoOpenChange", "0"])
    let close = app.navigationBars.buttons["Close"].firstMatch.waitOrFail()
    XCTAssertTrue(close.isHittable)
    attach("Viewer")
    try expectNeutral(close)
    try expectAccented(app.navigationBars.buttons["Next file"].firstMatch)
    close.tap()
    close.waitGone()
  }

  @MainActor
  func testBackKeepsTheSystemColorItsHistoryMenuAndItsSwipe() throws {
    launch(Self.purple + ["-demoSheet", "workspaceMemory", "-demoEmptyMemory", "YES"])
    let list = app.navigationBars["Workspace memory"].waitOrFail()
    try expectNeutral(list.buttons["Close"])
    let form = app.navigationBars["Add memory entry"]

    tap("Add entry")
    let back = form.waitOrFail().buttons["BackButton"].waitOrFail()
    attach("Native Back")
    try expectNeutral(back)
    // The menu opens under the finger, which would choose from it as it lifts.
    let below = form.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)).withOffset(CGVector(dx: 0, dy: 300))
    back.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 1, thenDragTo: below)
    attach("History menu")
    tapMenuItem("Workspace memory")
    form.waitGone()

    tap("Add entry")
    let edge = form.waitOrFail().coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 1))
      .withOffset(CGVector(dx: 2, dy: 200))
    edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: form.frame.width * 0.8, dy: 0)))
    form.waitGone()

    // An edit replaces the system's Back with the app's own, which asks first.
    tap("Add entry")
    form.waitOrFail()
    replaceText(in: field("Summary"), with: "Reply preferences")
    let held = form.buttons["Back"].waitOrFail()
    attach("Back that asks")
    try expectNeutral(held)
    held.tap()
    button("Discard").waitOrFail()
  }

  @MainActor
  func testASheetsCancelIsACloseButtonNamedCancel() throws {
    launch(Self.purple + ["-demoSheet", "newWorkspace"])
    let cancel = app.navigationBars.buttons["Cancel"].firstMatch.waitOrFail()
    attach("Sheet with Cancel")
    try expectNeutral(cancel)
    // The word would be wider than the round button.
    XCTAssertLessThanOrEqual(cancel.frame.width, cancel.frame.height + 8)
    cancel.tap()
    cancel.waitGone()
  }

  @MainActor
  func testANoticesCloseKeepsTheSystemColor() throws {
    let message = "Your changes have been kept in the working copy."
    launchDetail(Self.purple + ["-demoNotice", message])
    text(message).waitOrFail()
    let close = button("Close").waitOrFail()
    attach("Notice")
    try expectNeutral(close)
  }

  /// A notice goes by itself after five seconds, so this tap comes at once and has to work well before that.
  @MainActor
  func testANoticeClosesByATapBesideTheGlyph() {
    let message = "Your changes have been kept in the working copy."
    launchDetail(Self.purple + ["-demoNotice", message])
    let close = button("Close").waitOrFail()
    // The glyph is about 15 pt wide, its target 44 pt.
    close.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 16, dy: -12)).tap()
    text(message).waitGone(2)
  }

  // MARK: Colors

  /// Before Liquid Glass the system's own color is blue, with less red than green, where the purple accent has more.
  @MainActor
  private func expectNeutral(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) throws {
    let color = try strongestColor(element)
    if #available(iOS 26, *) {
      XCTAssertLessThan(saturation(color), 40, "\(element) is tinted: \(color)", file: file, line: line)
    } else {
      XCTAssertGreaterThan(saturation(color), 60, "\(element) has no color: \(color)", file: file, line: line)
      XCTAssertLessThan(color[0], color[1], "\(element) takes the accent: \(color)", file: file, line: line)
    }
  }

  @MainActor
  private func expectAccented(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) throws {
    let color = try strongestColor(element)
    XCTAssertGreaterThan(saturation(color), 60, "\(element) lost the accent: \(color)", file: file, line: line)
  }

  private func saturation(_ color: [Int]) -> Int { (color.max() ?? 0) - (color.min() ?? 0) }

  /// The red, green and blue of the most saturated point in the middle of `element`, which holds its glyph.
  @MainActor
  private func strongestColor(_ element: XCUIElement) throws -> [Int] {
    let image = try XCTUnwrap(element.waitOrFail().screenshot().image.cgImage)
    let (width, height) = (image.width, image.height)
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    try bytes.withUnsafeMutableBytes { buffer in
      let context = try XCTUnwrap(
        CGContext(
          data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    }
    var strongest = [0, 0, 0]
    for y in height / 4..<height * 3 / 4 {
      for x in width / 4..<width * 3 / 4 {
        let color = bytes[(y * width + x) * 4..<(y * width + x) * 4 + 3].map(Int.init)
        if saturation(color) > saturation(strongest) { strongest = color }
      }
    }
    return strongest
  }

  @MainActor
  private func attach(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }
}
