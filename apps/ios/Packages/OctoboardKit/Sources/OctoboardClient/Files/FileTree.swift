import Foundation
import OctoboardProtocol

/// One entry of a listed folder, with the wire path it is read by.
public struct FileNode: Equatable, Sendable, Identifiable {
  public var path: String
  public var entry: ControlOutput.BrowseEntry

  public var id: String { path }
  /// The name as shown.
  public var name: String { FilePaths.displayed(entry.name) }
  public var ignored: Bool { entry.ignored == true }

  /// Whether it opens as a folder: one, or a link to one inside the project.
  public var isFolder: Bool {
    entry.kind == .directory || (entry.kind == .symlink && entry.target == .directory)
  }

  /// Whether it opens in the viewer: a file, or a link to one inside the project.
  public var isOpenable: Bool {
    entry.kind == .file || (entry.kind == .symlink && entry.target == .file)
  }

  /// A link that leads outside the project, nowhere or to something that is no file or folder: listed, nothing behind
  /// it.
  public var isDeadLink: Bool { entry.kind == .symlink && !isFolder && !isOpenable }

  public init(directory: String, entry: ControlOutput.BrowseEntry) {
    self.path = FilePaths.child(directory, entry.name)
    self.entry = entry
  }
}

/// One folder of the project as the client holds it. A loaded one keeps its entries while a newer listing is on the
/// way (`refreshing`), so a refresh never blanks the tree.
public struct DirectoryListing: Equatable, Sendable {
  public enum Phase: Equatable, Sendable {
    case loading
    case loaded
    case failed(BrowseFailure)
  }

  public var phase: Phase
  /// The entries as the tree shows them: hidden names left out, folders first, in natural order.
  public var nodes: [FileNode]
  /// False when the listing stopped at a budget: the entries are those read before it did.
  public var complete: Bool
  public var refreshing: Bool

  public static let loading = DirectoryListing(phase: .loading, nodes: [], complete: true, refreshing: false)

  public init(phase: Phase, nodes: [FileNode], complete: Bool, refreshing: Bool) {
    self.phase = phase
    self.nodes = nodes
    self.complete = complete
    self.refreshing = refreshing
  }

  /// The listing `reply` makes of the folder at `directory`.
  public init(directory: String, entries: [ControlOutput.BrowseEntry], complete: Bool) {
    let visible = entries.filter { !FilePaths.isHiddenName($0.name) }.map { FileNode(directory: directory, entry: $0) }
    nodes = visible.sorted { a, b in
      if a.isFolder != b.isFolder { return a.isFolder }
      return FilePaths.compareNames(a.entry.name, b.entry.name) == .orderedAscending
    }
    phase = .loaded
    self.complete = complete
    refreshing = false
  }

  public var failure: BrowseFailure? {
    if case .failed(let failure) = phase { failure } else { nil }
  }
}

/// A row of the tree on screen.
public struct FileRow: Equatable, Sendable, Identifiable {
  public enum Kind: Equatable, Sendable {
    case node(FileNode)
    /// A folder being read, in a row under it.
    case loading
    /// A folder with nothing in it, in a row under it.
    case empty
    /// The selected file where its folder no longer lists it, struck through in its place ("The selected file" in
    /// `docs/product/project-pane.md`): `removed` when the folder's listing is complete, else not listed (the
    /// listing was cut short and the file may still be there).
    case missing(path: String, removed: Bool)
  }

  public var id: String
  public var depth: Int
  public var kind: Kind
}

/// The project's folder tree: which folders are open and what each listing holds. Folders start closed and are read
/// when first shown.
public struct FileTreeState: Equatable, Sendable {
  public private(set) var expanded: Set<String> = []
  public private(set) var listings: [String: DirectoryListing] = [:]
  /// The identity of the project's directory the listings were read from; they are dropped when it changes.
  public private(set) var rootID: String?

  public init() {}

  /// The rows on screen, top to bottom, below the project's own directory. `selected`, the file the viewer showed
  /// last, keeps a row where its folder is on screen even when that folder no longer lists it.
  public func rows(selected: String? = nil) -> [FileRow] {
    var rows: [FileRow] = []
    appendRows(of: "", depth: 0, selected: selected, into: &rows)
    return rows
  }

  /// Whether the selected file is gone from the listing of `directory`, which it belongs to.
  private func isMissing(_ selected: String?, from listing: DirectoryListing, of directory: String) -> Bool {
    guard let selected, FilePaths.parent(selected) == directory else { return false }
    return !listing.nodes.contains { $0.path == selected }
  }

  private func appendRows(of directory: String, depth: Int, selected: String?, into rows: inout [FileRow]) {
    guard let listing = listings[directory] else { return }
    var place: Int?
    if isMissing(selected, from: listing, of: directory), let selected {
      // Where the tree would list it: after the folders, among the files by name.
      let name = String(selected.dropFirst(directory.isEmpty ? 0 : directory.count + 1))
      place =
        listing.nodes.firstIndex { node in
          !node.isFolder && FilePaths.compareNames(name, node.entry.name) == .orderedAscending
        } ?? listing.nodes.count
    }
    for (index, node) in listing.nodes.enumerated() {
      if index == place, let selected { rows.append(missingRow(selected, listing: listing, depth: depth)) }
      rows.append(FileRow(id: node.path, depth: depth, kind: .node(node)))
      guard node.isFolder, expanded.contains(node.path), let child = listings[node.path] else { continue }
      switch child.phase {
      case .loading: rows.append(FileRow(id: "\(node.path)\u{0}loading", depth: depth + 1, kind: .loading))
      case .failed: break
      case .loaded:
        if child.nodes.isEmpty && !isMissing(selected, from: child, of: node.path) {
          rows.append(FileRow(id: "\(node.path)\u{0}empty", depth: depth + 1, kind: .empty))
        } else {
          appendRows(of: node.path, depth: depth + 1, selected: selected, into: &rows)
        }
      }
    }
    if place == listing.nodes.count, let selected { rows.append(missingRow(selected, listing: listing, depth: depth)) }
  }

  private func missingRow(_ path: String, listing: DirectoryListing, depth: Int) -> FileRow {
    FileRow(id: path, depth: depth, kind: .missing(path: path, removed: listing.complete))
  }

  public func isExpanded(_ path: String) -> Bool { expanded.contains(path) }

  /// Whether a folder is drawn open: expanded, and listed (a folder that could not be listed is drawn closed).
  public func isOpen(_ path: String) -> Bool {
    expanded.contains(path) && listings[path]?.failure == nil
  }

  /// Whether some folder is drawn open, for Collapse all folders.
  public var hasOpenFolder: Bool { expanded.contains { isOpen($0) } }

  /// The folders to list again: the project's own and every expanded folder whose parents are expanded, in the order
  /// they are shown.
  public func visibleFolders() -> [String] {
    var folders = [""]
    func walk(_ directory: String) {
      guard let listing = listings[directory] else { return }
      for node in listing.nodes where node.isFolder && expanded.contains(node.path) {
        folders.append(node.path)
        walk(node.path)
      }
    }
    walk("")
    return folders
  }

  /// Opens or closes the folder at `path`; true when it was opened and its listing is to be read (never listed, or
  /// listed with a failure, which opening again reads once more).
  @discardableResult
  public mutating func toggle(_ path: String) -> Bool {
    if expanded.contains(path) {
      expanded.remove(path)
      return false
    }
    expanded.insert(path)
    return true
  }

  /// Opens the folders leading to `path`, so its row is shown.
  public mutating func reveal(_ path: String) -> [String] {
    var opened: [String] = []
    var directory = FilePaths.parent(path)
    while !directory.isEmpty {
      if expanded.insert(directory).inserted { opened.append(directory) }
      directory = FilePaths.parent(directory)
    }
    return opened
  }

  /// Closes every folder, those inside folders already closed too.
  public mutating func collapseAll() {
    expanded.removeAll()
  }

  /// Marks the folder at `path` as being read: shown as loading when nothing is held, refreshing otherwise.
  public mutating func begin(_ path: String) {
    guard var held = listings[path] else {
      listings[path] = .loading
      return
    }
    if case .failed = held.phase {
      listings[path] = .loading
    } else {
      held.refreshing = true
      listings[path] = held
    }
  }

  /// Takes a listing of `path`. A listing read from another directory than the earlier ones (the project's directory
  /// replaced at the same path) drops everything held and starts again from it.
  public mutating func apply(_ listing: DirectoryListing, to path: String, rootID: String?) {
    if let rootID, let held = self.rootID, held != rootID {
      listings = [:]
      if path != "" { return }
    }
    if let rootID { self.rootID = rootID }
    listings[path] = listing
  }

  /// Marks the read of `path` as failed; what was listed stays when the failure is a lost connection.
  public mutating func fail(_ path: String, _ failure: BrowseFailure) {
    if failure == .connectionLost, var held = listings[path], held.phase == .loaded {
      held.refreshing = false
      listings[path] = held
      return
    }
    listings[path] = DirectoryListing(phase: .failed(failure), nodes: [], complete: true, refreshing: false)
  }

  /// The listing of the project's own directory, when it is on screen as one.
  public var root: DirectoryListing? { listings[""] }
}
