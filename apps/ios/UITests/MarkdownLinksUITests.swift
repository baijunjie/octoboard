import XCTest

/// Following the links of rendered Markdown, on iPhone and on iPad, where the document opens in a column beside another.
/// `-demoHoldLinks` shows each address opened in a toast.
final class MarkdownLinksUITests: UITestCase {
  private static let blocks = ["paragraph", "list", "quote", "table"]

  /// The middle of a link. Textual lays a view of its own over the text, so XCUITest may take the link itself for
  /// covered.
  @MainActor
  private func link(_ name: String, file: StaticString = #filePath, line: UInt = #line) -> XCUICoordinate {
    app.links[name].firstMatch.waitOrFail(file: file, line: line)
      .coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
  }

  @MainActor
  private func openLinksPage() {
    launchDetail([
      "-demoDevice", "0", "-demoSession", "s-coord", "-demoPanel", "report", "-demoReportLinks", "YES",
      "-demoHoldLinks", "YES",
    ])
    text("Links").waitOrFail()
  }

  @MainActor
  func testATapFollowsTheLinkInEveryKindOfBlock() {
    openLinksPage()
    for block in Self.blocks {
      link("the \(block) link").tap()
      text(containing: "https://example.com/\(block)").waitOrFail()
    }
  }

  /// A double tap also selects the word, and the app once crashed as the selection's menu opened.
  @MainActor
  func testADoubleTapOnALinkFollowsItAndOpensTheSelectionsMenu() {
    openLinksPage()
    link("the list link").doubleTap()
    text(containing: "https://example.com/list").waitOrFail()
    app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Copy'")).firstMatch.waitOrFail()
  }

  @MainActor
  func testATapFollowsALinkOfADocumentInTheViewer() {
    launchDetail(["-demoDevice", "0", "-demoPanel", "files", "-demoOpenFile", "README.md"])
    app.navigationBars["README.md"].waitOrFail()
    link("guide").tap()
    app.navigationBars["guide.md"].waitOrFail()
  }
}
