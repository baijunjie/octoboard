import Foundation
import ImageIO
import UniformTypeIdentifiers

/// How an image in a format the daemon does not take is converted before it is saved or attached
/// (`docs/product/pasting-images.md`): an image already in one of the formats the daemon takes (`PastedImage.Format`)
/// goes as it is, never re-encoded, so a photo is not inflated past the daemon's limit; any other is transcoded.
public enum ImageConversion: Sendable {
  case png, jpeg

  /// The pasteboard types an image is taken in as it is: the formats the daemon takes.
  public static let keptPasteboardTypes: Set = [
    UTType.png.identifier, UTType.jpeg.identifier, UTType.gif.identifier, UTType.webP.identifier,
  ]

  /// The pasteboard type to read a pasted image from: the first of `types`, in the pasteboard's own order (the app that
  /// copied it lists its original first), that is one of `keptPasteboardTypes`; else the first `isImage` says is an
  /// image (to be transcoded); else nil.
  public static func pasteboardType(among types: [String], isImage: (String) -> Bool) -> String? {
    types.first(where: keptPasteboardTypes.contains) ?? types.first(where: isImage)
  }

  /// `data` as it is when the daemon takes its format, else transcoded to `converting`, keeping its metadata (its
  /// orientation); nil when it cannot be read as an image.
  public static func prepared(_ data: Data, converting: ImageConversion) -> Data? {
    if PastedImage.format(of: data) != nil { return data }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else {
      return nil
    }
    let output = NSMutableData()
    let type = converting == .png ? UTType.png : UTType.jpeg
    guard let destination = CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil) else {
      return nil
    }
    let options: [CFString: Any] = converting == .jpeg ? [kCGImageDestinationLossyCompressionQuality: 0.9] : [:]
    CGImageDestinationAddImageFromSource(destination, source, 0, options as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return output as Data
  }
}
