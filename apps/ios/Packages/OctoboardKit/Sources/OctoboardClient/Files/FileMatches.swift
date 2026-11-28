import Foundation
import OctoboardProtocol

/// The result of a file-name search as the client holds it ("Filtering by file name" in
/// `docs/product/project-pane.md`): the matching files as a folder tree, only the folders leading to a match, each
/// open unless the person folded it.
public struct FileMatches: Equatable, Sendable {
  public enum Phase: Equatable, Sendable {
    case searching
    case loaded
    case failed(BrowseFailure)
  }

  public var phase: Phase
  public var paths: [String]
  public var ignored: Set<String>
  /// False when the search stopped at a budget or could not read some folders.
  public var complete: Bool

  public static let searching = FileMatches(phase: .searching, paths: [], ignored: [], complete: true)

  public init(phase: Phase, paths: [String], ignored: Set<String>, complete: Bool) {
    self.phase = phase
    self.paths = paths
    self.ignored = ignored
    self.complete = complete
  }

  public init(_ reply: ControlOutput.Event.ProjectFileMatches) {
    self.init(phase: .loaded, paths: reply.paths, ignored: Set(reply.ignored ?? []), complete: reply.complete)
  }

  /// The tree of the results, folders first at each level in natural order; a folder dimmed only when every result
  /// beneath it is ignored. `folded` holds the folders the person closed.
  public func rows(folded: Set<String>) -> [FileMatchRow] {
    final class Folder {
      var folders: [String: Folder] = [:]
      var files: [String] = []
      var allIgnored = true
    }
    let root = Folder()
    for path in paths {
      let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
      var folder = root
      let isIgnored = ignored.contains(path)
      for part in parts.dropLast() {
        let next = folder.folders[part] ?? Folder()
        folder.folders[part] = next
        if !isIgnored { next.allIgnored = false }
        folder = next
      }
      folder.files.append(path)
    }
    var rows: [FileMatchRow] = []
    func walk(_ folder: Folder, prefix: String, depth: Int) {
      let names = folder.folders.keys.sorted { FilePaths.compareNames($0, $1) == .orderedAscending }
      for name in names {
        let path = FilePaths.child(prefix, name)
        let child = folder.folders[name]!
        let open = !folded.contains(path)
        rows.append(FileMatchRow(path: path, depth: depth, isFolder: true, isOpen: open, ignored: child.allIgnored))
        if open { walk(child, prefix: path, depth: depth + 1) }
      }
      let files = folder.files.sorted {
        FilePaths.compareNames(FilePaths.baseName($0), FilePaths.baseName($1)) == .orderedAscending
      }
      for path in files {
        rows.append(
          FileMatchRow(path: path, depth: depth, isFolder: false, isOpen: false, ignored: ignored.contains(path)))
      }
    }
    walk(root, prefix: "", depth: 0)
    return rows
  }
}

/// A row of the file-name search results.
public struct FileMatchRow: Equatable, Sendable, Identifiable {
  public var path: String
  public var depth: Int
  public var isFolder: Bool
  public var isOpen: Bool
  public var ignored: Bool

  public var id: String { path }
  public var name: String { FilePaths.displayed(FilePaths.baseName(path)) }
}
