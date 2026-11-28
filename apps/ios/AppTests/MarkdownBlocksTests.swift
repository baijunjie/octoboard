import Testing

@testable import OctoboardFeatures

/// How a Markdown source is cut into the pieces `MarkdownView` lays out.
@Suite struct MarkdownBlocksTests {
  @Test(
    arguments: [
      (
        "a\n\n```swift\nlet x\n```\nb",
        [.prose("a"), .code(info: "swift", text: "let x", closed: true), .prose("b")]
      ),
      // A shorter run does not close the fence, as in a block still arriving.
      ("~~~~\nx\n~~~", [.code(info: "", text: "x\n~~~", closed: false)]),
      ("```\r\na\r\n```", [.code(info: "", text: "a", closed: true)]),
      ("- [ ] a\n- [x] b", [.prose("- \u{2610} a\n- \u{2611} b")]),
    ] as [(String, [MarkdownBlock])])
  func fencedCodeIsSetApartAndTaskBoxesAreDrawnAsGlyphs(markdown: String, blocks: [MarkdownBlock]) {
    #expect(MarkdownBlock.split(markdown) == blocks)
  }

  @Test func longProseIsCutOnlyWhereTheRestStandsAlone() {
    let long = String(repeating: "a", count: MarkdownBlock.proseTarget)
    #expect(MarkdownBlock.split("\(long)\n\nNext") == [.prose(long), .prose("Next")])
    // A list item may continue a list above it, and a definition may be used anywhere.
    #expect(MarkdownBlock.split("\(long)\n\n- item") == [.prose("\(long)\n\n- item")])
    let defined = "\(long)\n\nNext\n\n[a]: https://example.com"
    #expect(MarkdownBlock.split(defined) == [.prose(defined)])
  }

  @Test(arguments: [
    // Rules and bare marks.
    ("---", false), ("1. ---", false), ("> * * *", false), ("- \n- ", false), ("1.\n2.", false),
    // Code in a quote, code in a list item and indented code.
    ("> ```\n> make\n> ```", false), ("- ```\n  make\n  ```", false), ("    make", false),
    // A formula, which Textual draws in the text.
    ("> ```math\n> x^2\n> ```", true), ("- ```Math\n  x^2\n  ```", true),
    // Code with a word of prose before or after it.
    ("> Run:\n> ```\n> make\n> ```", true), ("> ```\n> make\n> ```\n> Done.", true),
    ("- Run:\n  ```\n  make\n  ```", true), ("- ```\n  make\n  ```\n  Done.", true),
    ("Run:\n\n    make", true), ("    make\n\nDone.", true),
    ("![Picture](picture.png)", true), ("![](picture.png)", true), ("42", true), ("word", true),
  ])
  func aPieceDrawsTextOnlyWithSomethingOutsideItsCode(prose: String, drawsText: Bool) {
    #expect(MarkdownBlock.drawsTextOutsideCode(prose) == drawsText)
  }
}
