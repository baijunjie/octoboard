import Foundation

/// The files a viewer opened from Files moves to ("Moving between files" in `docs/product/file-viewer.md`): the file
/// rows the tree shows, top to bottom, folders skipped and a collapsed folder's contents with them, or the file-name
/// filter's visible result rows while a filter is active. Moving stops at either end rather than going round.
public struct FileNeighbours: Equatable, Sendable {
  /// The wire path of the file before the one shown, nil on the first.
  public var previous: String?
  /// The wire path of the file after the one shown, nil on the last.
  public var next: String?

  public static let none = FileNeighbours(previous: nil, next: nil)

  public init(previous: String?, next: String?) {
    self.previous = previous
    self.next = next
  }

  /// The wire paths of the openable file rows on screen, top to bottom. With a filter the result rows (`matches`, minus
  /// the folders in `foldedMatches`), which are none until the search has answered.
  public static func visibleFiles(
    tree: FileTreeState, isFiltering: Bool, matches: FileMatches?, foldedMatches: Set<String>, selected: String? = nil
  ) -> [String] {
    if isFiltering {
      guard let matches else { return [] }
      return matches.rows(folded: foldedMatches).filter { !$0.isFolder }.map(\.path)
    }
    // The selected file its folder no longer lists keeps its row, so the files beside it are its neighbours.
    return tree.rows(selected: selected).compactMap { row in
      switch row.kind {
      case .node(let node) where node.isOpenable: node.path
      case .missing(let path, _): path
      default: nil
      }
    }
  }

  /// The neighbours of the file at `path` among `files`. A file the rows no longer hold (removed, or inside a folder
  /// since folded) keeps the place it would have in them, so Previous and Next move on to the files that were beside
  /// it.
  public static func around(_ path: String, in files: [String]) -> FileNeighbours {
    if let index = files.firstIndex(of: path) {
      return FileNeighbours(
        previous: index > 0 ? files[index - 1] : nil, next: index + 1 < files.count ? files[index + 1] : nil)
    }
    let place = files.firstIndex { FilePaths.comparePaths(path, $0) == .orderedAscending } ?? files.count
    return FileNeighbours(previous: place > 0 ? files[place - 1] : nil, next: place < files.count ? files[place] : nil)
  }
}

extension FilesModel {
  /// The neighbours of the file at `path` in the rows the panel shows now.
  public func neighbours(of path: String) -> FileNeighbours {
    FileNeighbours.around(
      path,
      in: FileNeighbours.visibleFiles(
        tree: tree, isFiltering: isFiltering, matches: matches, foldedMatches: foldedMatches, selected: selected))
  }
}
