import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// How a description's blocks are laid out: the room they take, and where they start.
@MainActor
@Suite struct DescriptionViewTests {
  private func height(_ text: String, width: CGFloat = 340) -> CGFloat {
    UIHostingController(rootView: DescriptionView(text))
      .sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
  }

  @Test func aBlankLineBeforeAListSpacesTheListAloneFromTheText() {
    let line = height("a")
    #expect(abs(height("a\n- b\n- c\n- d") - 4 * line) < 1)
    #expect(abs(height("a\n\n- b\n- c\n- d") - (4 * line + 8)) < 1)
    #expect(abs(height("a\n\n- b\n\n- c\n\n- d") - (4 * line + 24)) < 1)
  }

  @Test(arguments: ["`someLongIdentifier_x`", "**WWWWWWWWWWWW**"])
  func aColumnIsAsWideAsItsWidestWord(_ word: String) {
    func table(_ cell: String) -> String { "| Name | Value |\n|---|---|\n| \(cell) | b |" }
    #expect(abs(height(table(word), width: 300) - height(table("a"), width: 300)) < 1)
    #expect(abs(height("| \(word) |\n|---|\n| b |", width: 220) - height("| a |\n|---|\n| b |", width: 220)) < 1)
  }

  @Test func aLongTableIsLaidOut() {
    func table(_ rows: Int) -> String {
      let lines = (0..<rows).map { "| `identifier_\($0)` | word\($0) |" }
      return "| Name | Value |\n|---|---|\n" + lines.joined(separator: "\n")
    }
    let row = height(table(2)) - height(table(1))
    #expect(row > 20)
    #expect(abs(height(table(300)) - height(table(1)) - 299 * row) < 30)
  }

  @Test func aTableInAnItemStandsAsItDoesAlone() {
    let rows = ["| a | b |", "|---|---|", "| c | d |"]
    let inside = "- a\n\n" + rows.map { "  " + $0 }.joined(separator: "\n")
    #expect(abs(height(inside) - (height("a") + 8 + height(rows.joined(separator: "\n")))) < 1)
  }

  @Test(arguments: ["- [ ] a", "- [x] a\n- b", "1. [ ] a"])
  func aTasksBoxStaysInsideTheText(_ text: String) throws {
    let margin = 40
    let renderer = ImageRenderer(
      content: DescriptionView(text).foregroundStyle(.black).fixedSize().padding(CGFloat(margin)).background(.white))
    let image = try #require(renderer.cgImage)
    #expect(try #require(firstInk(image)) >= margin)
  }

  /// The name above it is in the primary colour, and only the weight of its headings and bold text may stand out.
  @Test(arguments: ["text", "## heading", "**bold**", "| a |\n|---|\n| b |", "- a\n1. b", "> quote"])
  func nothingInADescriptionIsAsDarkAsAName(_ text: String) throws {
    func darkest(_ view: some View) throws -> UInt8 {
      let renderer = ImageRenderer(
        content: view.font(.system(size: 60)).foregroundStyle(.primary).frame(width: 400).padding(20)
          .background(.white).environment(\.colorScheme, .light))
      let image = try #require(renderer.cgImage)
      return try #require(pixels(image).min())
    }
    #expect(try darkest(Text(verbatim: "name")) < 20)
    #expect(try darkest(DescriptionView(text)) > 100)
  }

  /// The first column of `image` with anything dark in it.
  private func firstInk(_ image: CGImage) -> Int? {
    let pixels = pixels(image)
    return (0..<image.width).first { x in (0..<image.height).contains { pixels[$0 * image.width + x] < 150 } }
  }

  /// The grey of each pixel, row by row.
  private func pixels(_ image: CGImage) -> [UInt8] {
    var pixels = [UInt8](repeating: 255, count: image.width * image.height)
    pixels.withUnsafeMutableBytes { bytes in
      CGContext(
        data: bytes.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
        bytesPerRow: image.width,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)?
        .draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    }
    return pixels
  }

  /// Every level measuring the next more than once would take minutes here.
  @Test func deepNestingIsLaidOut() {
    let list = (0..<15).map { String(repeating: "  ", count: $0) + "- a" }.joined(separator: "\n")
    let indent = String(repeating: "  ", count: 15)
    let table = ["| a | b |", "|---|---|", "| c | d |"].map { indent + $0 }.joined(separator: "\n")
    #expect(height(list + "\n\n" + table) > 15 * height("a"))
    for mark in ["> ", "- "] { #expect(height(String(repeating: mark, count: 1000) + "a") > height("a")) }
  }
}
