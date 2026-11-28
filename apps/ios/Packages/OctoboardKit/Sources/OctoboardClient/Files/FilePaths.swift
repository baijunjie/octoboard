import Foundation
import OctoboardProtocol

/// Wire paths and the order the project's tree shows names in (`packages/ui/src/project-browser/tree.ts`).
public enum FilePaths {
  /// The wire path of `name` inside the directory at `directory` (empty for the project's own).
  public static func child(_ directory: String, _ name: String) -> String {
    directory.isEmpty ? name : "\(directory)/\(name)"
  }

  /// The directory a wire path is in; empty for a path at the project's top.
  public static func parent(_ path: String) -> String {
    guard let slash = path.lastIndex(of: "/") else { return "" }
    return String(path[..<slash])
  }

  /// The last component of a wire path.
  public static func baseName(_ path: String) -> String {
    guard let slash = path.lastIndex(of: "/") else { return path }
    return String(path[path.index(after: slash)...])
  }

  /// A wire path as shown: each `%XX` decoded, the bytes read as UTF-8.
  public static func displayed(_ path: String) -> String { WirePath.displayed(path) }

  /// The names the tree leaves out at any depth: Git's own metadata and the files an operating system leaves in a
  /// folder (`docs/product/project-pane.md`, "What is listed"), compared ignoring the case of A-Z only.
  public static func isHiddenName(_ name: String) -> Bool {
    if name.hasPrefix("._") { return true }
    let folded = String(
      name.unicodeScalars.map { scalar in
        scalar.value >= 65 && scalar.value <= 90 ? Character(Unicode.Scalar(scalar.value + 32)!) : Character(scalar)
      })
    return hiddenNames.contains(folded)
  }

  private static let hiddenNames: Set<String> = [
    ".git", ".ds_store", ".appledouble", ".spotlight-v100", ".trashes", ".fseventsd", ".temporaryitems", "thumbs.db",
    "desktop.ini",
  ]

  /// Two names in tree order: by display text, case-insensitively and in natural order ("item 2" before "item 10");
  /// two that read the same are told apart by their wire forms, so the order is total.
  public static func compareNames(_ a: String, _ b: String) -> ComparisonResult {
    let shown = displayed(a).compare(displayed(b), options: [.caseInsensitive, .numeric])
    if shown != .orderedSame { return shown }
    return a == b ? .orderedSame : (a < b ? .orderedAscending : .orderedDescending)
  }

  /// Two wire paths in the order the tree would show them: component by component, a folder before a file at each
  /// level.
  public static func comparePaths(_ a: String, _ b: String) -> ComparisonResult {
    let left = a.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    let right = b.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    for index in 0..<min(left.count, right.count) {
      let leftIsFile = index == left.count - 1
      let rightIsFile = index == right.count - 1
      if leftIsFile != rightIsFile { return leftIsFile ? .orderedDescending : .orderedAscending }
      let result = compareNames(left[index], right[index])
      if result != .orderedSame { return result }
    }
    return left.count == right.count
      ? .orderedSame : (left.count < right.count ? .orderedAscending : .orderedDescending)
  }

  /// The absolute path of `path` on the daemon's host, under the resolved project directory `root`, for a person to
  /// paste: shown as the window shows paths.
  public static func absolute(root: String, path: String) -> String {
    let base = displayed(root)
    let separator = base.contains("\\") && !base.contains("/") ? "\\" : "/"
    let shown = displayed(path)
    if shown.isEmpty { return base }
    let tail = separator == "/" ? shown : shown.replacingOccurrences(of: "/", with: separator)
    return base.hasSuffix(separator) ? base + tail : base + separator + tail
  }
}
