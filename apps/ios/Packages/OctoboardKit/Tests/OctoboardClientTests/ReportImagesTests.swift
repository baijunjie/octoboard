import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import OctoboardClient

/// A 1×1 PNG.
private let png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

/// The images VoiceOver names in a piece of a page's Markdown, in order.
private func images(_ markdown: String) -> [ReportImages.Embedded] {
  ReportImages.readable(markdown) { $0.alt }?.images ?? []
}

@Suite struct ReportImagesTests {
  @Test func onlyADataURLOfAnImageTypeIsEmbedded() {
    #expect(ReportImages.bytes(of: "data:image/png;base64,\(png)") == Data(base64Encoded: png))
    #expect(ReportImages.bytes(of: "DATA:IMAGE/PNG;BASE64,\(png)") == Data(base64Encoded: png))
    #expect(ReportImages.bytes(of: "data:image/svg+xml,%3Csvg%2F%3E") == Data("<svg/>".utf8))
    #expect(ReportImages.bytes(of: "data:application/octet-stream;base64,\(png)") == nil)
    #expect(ReportImages.bytes(of: "data:;base64,\(png)") == nil)
    #expect(ReportImages.bytes(of: "data:image/;base64,\(png)") == nil)
    #expect(ReportImages.bytes(of: "https://example.com/a.png") == nil)
    #expect(ReportImages.bytes(of: "screenshots/build.png") == nil)
  }

  @Test func onlyAnImageTheSystemDecodesIsDrawable() {
    #expect(ReportImages.isDrawable("data:image/png;base64,\(png)"))
    #expect(!ReportImages.isDrawable("data:image/png;base64,AAAA"))
    #expect(!ReportImages.isDrawable("data:image/svg+xml,%3Csvg%2F%3E"))
    #expect(!ReportImages.isDrawable("data:application/octet-stream;base64,\(png)"))
  }

  /// A PNG of one colour, a few kilobytes at any size.
  private func plain(_ width: Int, _ height: Int) throws -> Data {
    let context = try #require(
      CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
    let data = NSMutableData()
    let file = try #require(CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(file, try #require(context.makeImage()), nil)
    #expect(CGImageDestinationFinalize(file))
    return data as Data
  }

  @Test func aLargeImageIsDecodedWithNoMorePixelsThanItsPlaceNeeds() throws {
    let data = try plain(8000, 2000)
    let reduced = try #require(ReportImages.reduced(data, to: .page))
    #expect(reduced.image.width * reduced.image.height <= 4_000_000)
    // The image keeps the size it has, and its shape.
    #expect(abs(Double(reduced.image.width) / reduced.scale - 8000) < 8)
    #expect(abs(Double(reduced.image.height) / reduced.scale - 2000) < 8)
    #expect(ReportImages.reduced(data, to: .viewer) == nil)
    #expect(ReportImages.isDrawable(data))
  }

  @Test func anImageTooLargeToDecodeIsNotDrawn() throws {
    let data = try plain(20_000, 6000)
    #expect(!ReportImages.isDrawable(data))
    #expect(ReportImages.reduced(data, to: .viewer) == nil)
  }

  @Test func anOpenLinkCarriesTheImageAndNoOtherLinkPassesForOne() throws {
    let image = ReportImages.Embedded(alt: "Build screenshot", source: "data:image/png;base64,\(png)")
    let link = try #require(ReportImages.openLink(for: image))
    #expect(ReportImages.opened(link) == image)
    #expect(ReportImages.opened(try #require(URL(string: "https://example.com/?src=x"))) == nil)
    #expect(ReportImages.opened(try #require(URL(string: "data:image/png;base64,\(png)"))) == nil)
    let undecodable = ReportImages.Embedded(alt: "", source: "data:image/png;base64,AAAA")
    #expect(ReportImages.opened(try #require(ReportImages.openLink(for: undecodable))) == nil)
  }

  @Test func theImagesOfAPageAreThoseItsMarkdownShowsDefinitionsIncluded() {
    let markdown = """
      Before ![Inline](data:image/png;base64,\(png)) after.

      ![Build screenshot][shot] and ![Remote](https://example.com/a.png) and ![Bytes](data:application/octet-stream;base64,\(png))

      [shot]: data:image/png;base64,\(png)
      """
    #expect(
      images(markdown).map(\.alt) == ["Inline", "Build screenshot"])
    #expect(images("No images here.").isEmpty)
  }

  @Test func aLinkedImageIsWrittenAsTheImageAndAMarkerOutsideCodeSpans() {
    #expect(ReportImages.prepared("No linked image [here](x).") == "No linked image [here](x).")
    let prepared = ReportImages.prepared("A [![Shot][shot]](https://example.com/a?b=c) and `[![x](y)](z)`.")
    #expect(prepared.hasPrefix("A ![Shot][shot][\u{2060}](<octoboard-report-linked-image:link?href="))
    #expect(prepared.hasSuffix(") and `[![x](y)](z)`."))
    #expect(!prepared.contains("[![Shot]"))
  }

  @Test func anImageOpensAndALinkedOneKeepsItsLinkWithAnExpandAfterIt() throws {
    let markdown = """
      ![Plain](data:image/png;base64,\(png)) [![Linked](data:image/png;base64,\(png))](https://example.com) \
      [![Remote](https://example.com/a.png)](https://example.com/b) ![Bytes](data:image/png;base64,AAAA)
      """
    var parsed = try AttributedString(markdown: ReportImages.prepared(markdown))
    var expanded: [URL] = []
    ReportImages.makeOpenable(&parsed) { link in
      expanded.append(link)
      var control = AttributedString("+")
      control.link = link
      return control
    }
    func run(_ text: String) -> AttributedString.Runs.Run? {
      parsed.runs.first { String(parsed[$0.range].characters) == text }
    }
    #expect(try #require(run("Plain")).link.flatMap(ReportImages.opened)?.alt == "Plain")
    let linked = try #require(run("Linked"))
    #expect(linked.imageURL != nil)
    #expect(linked.link == URL(string: "https://example.com"))
    #expect(try #require(run("+")).link.flatMap(ReportImages.opened)?.alt == "Linked")
    #expect(expanded.count == 1)
    // An image the app cannot draw shows as its description, a linked one with its link, and no marker is left.
    #expect(try #require(run("Remote")).link == URL(string: "https://example.com/b"))
    #expect(try #require(run("Bytes")).link == nil)
    #expect(!String(parsed.characters).contains("\u{2060}"))
    #expect(!parsed.runs.contains { $0.link?.scheme == "octoboard-report-linked-image" })
  }

  @Test func theImagesOfAPageIncludeLinkedOnes() {
    let markdown = "[![Linked](data:image/png;base64,\(png))](https://example.com)"
    #expect(images(markdown).map(\.alt) == ["Linked"])
  }

  @Test func anOpenLinkKeepsADescriptionThatLooksLikeAQuery() throws {
    let image = ReportImages.Embedded(alt: "a&b=c+d %20 \u{1F600}", source: "data:image/png;base64,\(png)")
    let link = try #require(ReportImages.openLink(for: image))
    #expect(ReportImages.opened(link) == image)
  }

  @Test(arguments: ["```", "~~~"])
  func aCodeBlockShowsItsLinkedImageMarkdownAsWritten(_ fence: String) {
    let code = "\(fence)markdown\n[![Build](https://example.com/badge.svg)](https://example.com/ci)\n\(fence)"
    #expect(ReportImages.prepared("Before.\n\n\(code)\n\nAfter.") == "Before.\n\n\(code)\n\nAfter.")
  }

  @Test(arguments: [
    ("https://example.com/wiki/A_(b)", "https://example.com/wiki/A_(b)"),
    ("https://example.com/ci \"Build status\"", "https://example.com/ci"),
  ])
  func aLinkedImageKeepsItsLinkWhateverTheLinkLooksLike(_ written: String, _ link: String) throws {
    let markdown = "[![Linked](data:image/png;base64,\(png))](\(written))"
    var parsed = try AttributedString(markdown: ReportImages.prepared(markdown))
    ReportImages.makeOpenable(&parsed) { _ in AttributedString("+") }
    let linked = try #require(parsed.runs.first { String(parsed[$0.range].characters) == "Linked" })
    #expect(linked.imageURL != nil)
    #expect(linked.link == URL(string: link))
    #expect(String(parsed.characters) == "Linked+")
  }

  @Test func anIndentedCodeBlockShowsItsLinkedImageMarkdownAsWrittenAndAParagraphsIndentedLineDoesNot() {
    let code = "    [![Build](https://example.com/badge.svg)](https://example.com/ci)"
    #expect(ReportImages.prepared("Before.\n\n\(code)\n\nAfter.") == "Before.\n\n\(code)\n\nAfter.")
    let continued = ReportImages.prepared("Before\n    [![Build](a.svg)](https://example.com/ci)")
    #expect(continued.contains("octoboard-report-linked-image"))
  }

  @Test func anIndentedLineInsideALooseListItemIsTheItemsTextNotCode() {
    let linked = "[![Build](a.svg)](https://example.com/ci)"
    // A continuation paragraph and a nested item, each after a blank line, indented to the item's content.
    let items = [
      "- First\n\n    \(linked)", "1. First\n\n   - Nested\n\n     \(linked)", "-   First\n\n    \(linked)",
    ]
    for markdown in items {
      #expect(ReportImages.prepared(markdown).contains("octoboard-report-linked-image"), "\(markdown)")
    }
    // Four more than the item's content is code inside the item; after the list ends it is code again.
    let insideCode = "- First\n\n      \(linked)"
    #expect(ReportImages.prepared(insideCode) == insideCode)
    let afterList = "- First\n\nParagraph.\n\n    \(linked)"
    #expect(ReportImages.prepared(afterList) == afterList)
  }

  @Test func anIndentedLineStraightAfterAHeadingOrAClosingFenceIsCode() {
    let code = "    [![Build](a.svg)](https://example.com/ci)"
    for markdown in ["# Results\n\(code)", "```\nx\n```\n\(code)"] {
      #expect(ReportImages.prepared(markdown) == markdown, "\(markdown)")
    }
    // A heading's own text, and a paragraph's line, are not followed by code.
    #expect(ReportImages.prepared("#Results\n\(code)").contains("octoboard-report-linked-image"))
  }

  @Test func aPieceOfSeveralBlocksIsReadWithItsBlocksApart() {
    let markdown = "## Results\n\nThe run ![Build](data:image/png;base64,\(png)) passed.\n\n- one\n- two"
    let label = ReportImages.readable(markdown) { "image \($0.alt)" }?.label
    #expect(label == "Results The run image Build passed. one two")
  }

  @Test func anEscapedBracketOpensNoLinkedImage() {
    let written = "\\[![Build](a.svg)](https://example.com/ci)"
    #expect(ReportImages.prepared(written) == written)
  }

  @Test func anImageWithNoDescriptionStillOpens() throws {
    let markdown = "![](data:image/png;base64,\(png))"
    #expect(images(markdown).map(\.alt) == [""])
    var parsed = try AttributedString(markdown: ReportImages.prepared(markdown))
    ReportImages.makeOpenable(&parsed) { _ in AttributedString("+") }
    #expect(parsed.runs.contains { $0.link.flatMap(ReportImages.opened) != nil })
  }

  @Test func anImageLinkedToARelativeAddressOpensTheImageRatherThanADeadLink() throws {
    let markdown = "[![Linked](data:image/png;base64,\(png))](docs/build.md)"
    var parsed = try AttributedString(markdown: ReportImages.prepared(markdown))
    ReportImages.makeOpenable(&parsed) { _ in AttributedString("+") }
    let linked = try #require(parsed.runs.first { String(parsed[$0.range].characters) == "Linked" })
    #expect(linked.link.flatMap(ReportImages.opened)?.alt == "Linked")
    #expect(String(parsed.characters) == "Linked")
  }

  @Test func aPercentEncodedImageIsDecodedOnceIntoItsBytes() throws {
    let bytes = try #require(Data(base64Encoded: png))
    let encoded = bytes.map { String(format: "%%%02X", $0) }.joined()
    #expect(ReportImages.bytes(of: "data:image/png,\(encoded)") == bytes)
    #expect(ReportImages.isDrawable("data:image/png,\(encoded)"))
    #expect(ReportImages.bytes(of: "data:image/svg+xml,100%2525") == Data("100%25".utf8))
    #expect(ReportImages.bytes(of: "data:image/svg+xml,%zz") == nil)
  }

  @Test func aPieceIsReadWithEachImageNamedInItsPlace() throws {
    let markdown =
      "See ![Build](data:image/png;base64,\(png)) and [![](data:image/png;base64,\(png))](https://example.com)."
    let readable = try #require(ReportImages.readable(markdown) { $0.alt.isEmpty ? "Image" : $0.alt })
    #expect(readable.label == "See Build and Image.")
    #expect(readable.images.map(\.alt) == ["Build", ""])
    #expect(ReportImages.readable("![Remote](https://example.com/a.png)") { $0.alt } == nil)
  }

  @Test func aPieceOffersItsImagesAndLinksInTheTextsOrderALinkedImagesLinkFirst() throws {
    let markdown =
      "![Build](data:image/png;base64,\(png)) [the **run** log](https://example.com/log), [guide](guide.md) and "
      + "[![Chart](data:image/png;base64,\(png))](https://example.com/chart)."
    let readable = try #require(ReportImages.readable(markdown) { $0.alt })
    let build = ReportImages.Embedded(alt: "Build", source: "data:image/png;base64,\(png)")
    let chart = ReportImages.Embedded(alt: "Chart", source: "data:image/png;base64,\(png)")
    #expect(
      readable.actions == [
        .image(build, linked: false),
        .link(text: "the run log", url: URL(string: "https://example.com/log")!),
        .link(text: "Chart", url: URL(string: "https://example.com/chart")!),
        .image(chart, linked: true),
      ])
  }

  @Test func aFenceInsideAListItemIsJudgedFromTheItemsContent() {
    let fenced = "- Step\n\n    ```\n    [![Build](a.svg)](https://example.com/ci)\n    ```"
    let prepared = ReportImages.prepared(fenced + "\n\nAfter [![x](a.svg)](https://example.com/y).")
    #expect(prepared.hasPrefix(fenced + "\n\nAfter "))
    #expect(prepared.dropFirst(fenced.count).contains("octoboard-report-linked-image"))
  }

  @Test func aFenceRightAfterAnItemsTextAndToItsLeftEndsTheItem() {
    // The fence opens at column 0, ending the item, so its closing fence is judged from there too.
    let fenced = "- a\n```\n[![Build](a.svg)](https://example.com/ci)\n    ```\n```"
    let prepared = ReportImages.prepared(fenced + "\n\nAfter [![x](a.svg)](https://example.com/y).")
    #expect(prepared.hasPrefix(fenced + "\n\nAfter "))
    #expect(prepared.dropFirst(fenced.count).contains("octoboard-report-linked-image"))
  }

  @Test func aMarkerAfterAnUndefinedReferenceIsPairedWithNoEarlierImage() throws {
    let markdown = "![A](data:image/png;base64,\(png)) text [![B][undefined]](https://example.com/x)"
    let readable = try #require(ReportImages.readable(markdown) { $0.alt })
    #expect(readable.actions.first == .image(.init(alt: "A", source: "data:image/png;base64,\(png)"), linked: false))
    #expect(!readable.actions.contains(.link(text: "A", url: URL(string: "https://example.com/x")!)))
  }

  @Test func aLinkedImageTheAppDoesNotDrawOffersItsLinkByItsDescription() throws {
    let markdown =
      "![A](data:image/png;base64,\(png)) [![Build](https://example.com/badge.svg)](https://example.com/ci)"
    let readable = try #require(ReportImages.readable(markdown) { $0.alt })
    #expect(
      readable.actions == [
        .image(.init(alt: "A", source: "data:image/png;base64,\(png)"), linked: false),
        .link(text: "Build", url: URL(string: "https://example.com/ci")!),
      ])
  }

  @Test func aLineToTheLeftOfAnItemsContentEndsTheItemAndItsFence() throws {
    // The column-0 fence opens a new block rather than closing the item's, so what follows is code.
    let markdown = "- Step\n\n  ```\n  x\n```\n\nAfter [![x](a.svg)](https://example.com/y)"
    #expect(ReportImages.prepared(markdown) == markdown)
    let parsed = try AttributedString(markdown: markdown)
    let after = try #require(parsed.runs.first { String(parsed[$0.range].characters).contains("After") })
    let kinds = after.presentationIntent?.components.map(\.kind) ?? []
    #expect(kinds.contains { if case .codeBlock = $0 { true } else { false } })
  }

  @Test func aLinkWithNoTextIsNamedByItsImageOrOfferedByNone() throws {
    let markdown =
      "![A](data:image/png;base64,\(png)) [![](https://example.com/badge.svg)](https://example.com/ci) "
      + "[ ](https://example.com/empty)"
    let readable = try #require(ReportImages.readable(markdown) { $0.alt.isEmpty ? "Image" : $0.alt })
    #expect(
      readable.actions == [
        .image(.init(alt: "A", source: "data:image/png;base64,\(png)"), linked: false),
        .link(text: "Image", url: URL(string: "https://example.com/ci")!),
      ])
  }
}
