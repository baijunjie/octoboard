import Foundation
import OctoboardProtocol

/// Where an address written in a Markdown document may lead (`packages/ui/src/viewer/markdown/projectAddress.ts`),
/// resolved against the document's own wire path. Nothing in the text may leave the project: a path that would, or that
/// is not a project file at all, is refused rather than read.
public enum ViewerAddress: Equatable, Sendable {
  /// A place in the same document.
  case anchor(String)
  /// A web or mail address, to open outside the app.
  case external(URL)
  /// A file of the project, as a wire path.
  case file(path: String, fragment: String?)
  case refused

  /// Resolves `href` as written in the document at `documentPath`, its percent-escapes not yet decoded.
  public static func resolve(_ href: String, documentPath: String) -> ViewerAddress {
    let trimmed = href.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty || trimmed.contains("\0") || trimmed.contains("\\") { return .refused }
    if trimmed.hasPrefix("#") { return .anchor(String(trimmed.dropFirst())) }
    // A scheme-relative address would be fetched from wherever the document was found.
    if trimmed.hasPrefix("//") { return .refused }
    if let external = openable(trimmed) { return .external(external) }
    if hasScheme(trimmed) || trimmed.hasPrefix("/") { return .refused }

    let hash = trimmed.firstIndex(of: "#")
    let beforeHash = hash.map { String(trimmed[..<$0]) } ?? trimmed
    let fragment = hash.map { String(trimmed[trimmed.index(after: $0)...]) }
    let pathPart = beforeHash.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(
      String.init)
    var segments: [String] = []
    if let slash = documentPath.lastIndex(of: "/") {
      segments = documentPath[..<slash].split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    }
    for part in (pathPart ?? "").split(separator: "/", omittingEmptySubsequences: true) {
      guard let name = part.removingPercentEncoding else { return .refused }
      if name.isEmpty || name == "." { continue }
      if name == ".." {
        if segments.isEmpty { return .refused }
        segments.removeLast()
        continue
      }
      if name.contains("/") || name.contains("\\") || name.contains("\0") { return .refused }
      // A wire path writes a literal `%` as `%25`.
      segments.append(name.replacingOccurrences(of: "%", with: "%25"))
    }
    if segments.isEmpty { return .refused }
    let path = segments.joined(separator: "/")
    return .file(path: path, fragment: fragment?.isEmpty == false ? fragment : nil)
  }

  /// An address the system may open: absolute, and one a person or a mail client takes.
  private static func openable(_ href: String) -> URL? {
    guard let url = URL(string: href), let scheme = url.scheme?.lowercased() else { return nil }
    switch scheme {
    case "http", "https": return url.host?.isEmpty == false ? url : nil
    case "mailto": return url
    default: return nil
    }
  }

  private static func hasScheme(_ href: String) -> Bool {
    guard let colon = href.firstIndex(of: ":"), let first = href.first, first.isASCII, first.isLetter else {
      return false
    }
    return href[..<colon].allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "+-.".contains($0)) }
  }
}

/// Names of the file a viewer shows.
public enum ViewerPaths {
  /// The file's name as shown: the last component of its wire path, each `%XX` decoded.
  public static func displayedName(_ path: String) -> String {
    let name = path.lastIndex(of: "/").map { String(path[path.index(after: $0)...]) } ?? path
    return WirePath.displayed(name)
  }

  /// The name a saved or shared copy of the file gets: its own, with what a file name cannot hold replaced, so the copy
  /// is named as the file.
  public static func saveName(_ path: String) -> String {
    let name = displayedName(path)
      .map { $0 == "/" || $0 == ":" || $0 == "\0" ? "_" : $0 }
      .reduce(into: "") { $0.append($1) }
      .trimmingCharacters(in: .whitespaces)
    return name.isEmpty || name == "." || name == ".." ? "file" : name
  }
}
