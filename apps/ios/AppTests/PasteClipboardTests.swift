import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite struct PasteClipboardTests {
  /// The `Octoboard` scheme launches the tests with `-demoClipboard YES`. Without the app's own clipboard the test stops
  /// before it copies.
  @Test func aCopyStaysOffTheSystemClipboardInDemoMode() throws {
    let demo = try #require(PasteClipboard.demo)
    try #require(demo.name != .general)
    try #require(PasteClipboard.board === demo)
    copyToPasteboard("feat/sidebar")
    #expect(demo.string == "feat/sidebar")
  }
}
