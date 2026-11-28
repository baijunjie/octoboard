import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import OctoboardClient

@Suite struct ImageConversionTests {
  /// A 2×2 image encoded as `type`.
  private func image(_ type: UTType) throws -> Data {
    let pixels: [UInt8] = Array(repeating: 200, count: 2 * 2 * 4)
    let context = try #require(
      CGContext(
        data: UnsafeMutableRawPointer(mutating: pixels), width: 2, height: 2, bitsPerComponent: 8, bytesPerRow: 8,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let cgImage = try #require(context.makeImage())
    let output = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, cgImage, nil)
    #expect(CGImageDestinationFinalize(destination))
    return output as Data
  }

  @Test(arguments: [UTType.png, .jpeg, .gif])
  func anImageInAFormatTheDaemonTakesGoesAsItIs(type: UTType) throws {
    let data = try image(type)
    #expect(ImageConversion.prepared(data, converting: .png) == data)
    #expect(ImageConversion.prepared(data, converting: .jpeg) == data)
  }

  @Test func aWebPImageGoesAsItIs() {
    let webp = Data("RIFF\u{0}\u{0}\u{0}\u{0}WEBPVP8 ".utf8)
    #expect(ImageConversion.prepared(webp, converting: .png) == webp)
  }

  @Test(arguments: [(ImageConversion.png, PastedImage.Format.png), (.jpeg, .jpeg)])
  func anImageInAnotherFormatIsTranscoded(converting: ImageConversion, format: PastedImage.Format) throws {
    let tiff = try image(.tiff)
    #expect(PastedImage.format(of: tiff) == nil)
    let prepared = try #require(ImageConversion.prepared(tiff, converting: converting))
    #expect(PastedImage.format(of: prepared) == format)
  }

  @Test func whatIsNoImageIsRefused() {
    #expect(ImageConversion.prepared(Data("not an image".utf8), converting: .png) == nil)
  }

  @Test func aPastedImageIsReadInTheFirstFormatTheDaemonTakesInThePasteboardsOrder() {
    let isImage: (String) -> Bool = { UTType($0)?.conforms(to: .image) == true }
    #expect(
      ImageConversion.pasteboardType(among: ["public.heic", "public.jpeg", "public.png"], isImage: isImage)
        == "public.jpeg")
    #expect(
      ImageConversion.pasteboardType(among: ["public.heic", "org.webmproject.webp"], isImage: isImage)
        == "org.webmproject.webp")
    #expect(
      ImageConversion.pasteboardType(among: ["public.utf8-plain-text", "public.heic"], isImage: isImage)
        == "public.heic")
    #expect(ImageConversion.pasteboardType(among: ["public.utf8-plain-text"], isImage: isImage) == nil)
  }
}
