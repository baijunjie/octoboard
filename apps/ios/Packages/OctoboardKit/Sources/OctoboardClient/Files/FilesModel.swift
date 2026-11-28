import Foundation
import Observation
import OctoboardProtocol

/// The two modes of the Files panel: the project's directory, and its Git review ("Files and Git" in
/// `docs/product/project-pane.md`).
public enum FilesMode: String, Sendable, CaseIterable {
  case files
  case git
}

/// The Files mode of a project's panel: its folder tree read live from disk, one folder at a time as it opens, the
/// file-name filter, and the state both modes share (the mode, the project's source). Kept for as long as the device
/// is shown, so a reopened panel comes back as it was.
@MainActor
@Observable
public final class FilesModel {
  /// How old the last read of what is on screen must be for coming back to read it again at once.
  public static let catchUpAfter: TimeInterval = 5
  /// How often what is on screen is read again while the panel is shown.
  public static let refreshEvery: Duration = .seconds(10)

  public let project: String
  public let source: ProjectSourceModel
  public let git: GitModel
  public let content: ContentSearchModel

  public var mode: FilesMode = .files
  public private(set) var tree = FileTreeState()

  public var filterVisible = false
  public private(set) var filterText = ""
  public private(set) var includeIgnored = false
  public private(set) var matches: FileMatches?
  public var foldedMatches: Set<String> = []
  /// The tree's selected file: the one a viewer opened from the tree or its filter results showed last, whose row is
  /// tinted, and kept struck through in its place once its folder no longer lists it.
  public var selected: String?

  @ObservationIgnored private let client: DeviceClient
  @ObservationIgnored private var treeReadAt: Date?
  @ObservationIgnored private var searchTask: Task<Void, Never>?

  public init(client: DeviceClient, project: String) {
    self.client = client
    self.project = project
    let source = ProjectSourceModel(client: client, project: project)
    self.source = source
    git = GitModel(client: client, project: project, source: source)
    content = ContentSearchModel(client: client, project: project)
    #if DEBUG
      // `-demoFilesMode git` opens the demo panel in the Git mode.
      if UserDefaults.standard.string(forKey: "demoFilesMode") == "git" { mode = .git }
      // `-demoGroupByFolder YES` groups the change list by folder.
      if UserDefaults.standard.bool(forKey: "demoGroupByFolder") { git.byFolder = true }
    #endif
  }

  /// The trimmed filter, which searches when it is not empty.
  public var activeFilter: String { filterText.trimmingCharacters(in: .whitespacesAndNewlines) }
  public var isFiltering: Bool { !activeFilter.isEmpty }

  // MARK: Tree

  /// Reads the project's own folder the first time the panel is shown.
  public func start() async {
    if tree.root == nil { await refreshTree(askedByPerson: false) }
    if source.info == nil { await source.refresh() }
  }

  /// Opens or closes the folder at `path`, reading it when it opens.
  public func toggle(_ path: String) {
    guard tree.toggle(path) else {
      // Folding a folder in the tree folds it in the filter results too; opening it clears that.
      foldedMatches.insert(path)
      return
    }
    foldedMatches.remove(path)
    Task { await list(path, askedByPerson: true) }
  }

  public var canCollapseAll: Bool {
    guard isFiltering else { return tree.hasOpenFolder }
    return matches?.paths.contains { path in
      guard let slash = path.firstIndex(of: "/") else { return false }
      return !foldedMatches.contains(String(path[..<slash]))
    } ?? false
  }

  public func collapseAll() {
    if isFiltering {
      // Fold descendants too, so opening a result folder again reveals only its immediate children.
      for path in matches?.paths ?? [] {
        var folder = FilePaths.parent(path)
        while !folder.isEmpty {
          foldedMatches.insert(folder)
          folder = FilePaths.parent(folder)
        }
      }
      return
    }
    foldedMatches.formUnion(tree.expanded)
    tree.collapseAll()
  }

  /// Reads the folder at `path` and takes the listing, unless what it answers is no longer what is shown.
  public func list(_ path: String, askedByPerson: Bool = false) async {
    tree.begin(path)
    let result = await client.fetch(
      FilesRequests.list(project, path: path), askedByPerson: askedByPerson ? true : nil)
    switch result {
    case .success(.projectDir(let reply)) where reply.project == project && reply.worktree == nil && reply.path == path:
      tree.apply(
        DirectoryListing(directory: path, entries: reply.entries, complete: reply.complete), to: path,
        rootID: reply.rootId)
    case .success: break
    case .failure(let failure): tree.fail(path, failure)
    case nil: break
    }
  }

  /// Lists every visible folder of the unfiltered tree again, or repeats the name search.
  public func refresh(askedByPerson: Bool = false) async {
    if isFiltering {
      await searchNames()
    } else {
      await refreshTree(askedByPerson: askedByPerson)
    }
    if askedByPerson { await source.refresh(askedByPerson: true) }
  }

  private func refreshTree(askedByPerson: Bool) async {
    treeReadAt = Date()
    let folders = tree.visibleFolders()
    await withTaskGroup(of: Void.self) { group in
      for folder in folders { group.addTask { await self.list(folder, askedByPerson: askedByPerson) } }
    }
    treeReadAt = Date()
  }

  /// The periodic refresh while the Files mode is shown: none for a name search.
  public func autoRefresh() async {
    guard mode == .files, !isFiltering else { return }
    await refreshTree(askedByPerson: false)
  }

  /// The panel came back on screen: read again what is more than a few seconds old.
  public func becameVisible() async {
    switch mode {
    case .files:
      if isFiltering {
        await searchNames()
      } else if tree.root != nil, Date().timeIntervalSince(treeReadAt ?? .distantPast) > Self.catchUpAfter {
        await refreshTree(askedByPerson: false)
      }
    case .git:
      await git.becameVisible()
    }
  }

  /// The connection is back: ask again for everything on screen.
  public func reconnected() async {
    await source.refresh()
    switch mode {
    case .files: await refresh()
    case .git: await git.refresh()
    }
    await content.reconnected()
  }

  // MARK: Name filter

  public func setFilter(_ text: String) {
    filterText = text
    scheduleSearch()
  }

  public func setIncludeIgnored(_ include: Bool) {
    includeIgnored = include
    if isFiltering { Task { await searchNames() } }
  }

  /// Closing the field drops its text and the include-ignored choice.
  public func closeFilter() {
    filterVisible = false
    filterText = ""
    includeIgnored = false
    matches = nil
    foldedMatches = []
    searchTask?.cancel()
  }

  private func scheduleSearch() {
    searchTask?.cancel()
    guard isFiltering else {
      matches = nil
      return
    }
    matches = .searching
    searchTask = Task {
      try? await Task.sleep(for: .milliseconds(250))
      if Task.isCancelled { return }
      await searchNames()
    }
  }

  /// Searches the project's file names for the filter and takes the matches unless the filter moved on meanwhile.
  public func searchNames() async {
    let query = activeFilter
    guard !query.isEmpty else { return }
    if matches == nil || matches?.phase != .loaded { matches = .searching }
    let ignored = includeIgnored
    let result = await client.fetch(
      FilesRequests.searchFiles(project, query: query, includeIgnored: ignored),
      slot: FilesSlot.list(project, "files"))
    guard query == activeFilter, ignored == includeIgnored else { return }
    switch result {
    case .success(.projectFileMatches(let reply)) where reply.project == project && reply.query == query:
      matches = FileMatches(reply)
    case .success: break
    case .failure(let failure):
      if failure == .connectionLost, matches?.phase == .loaded { return }
      matches = FileMatches(phase: .failed(failure), paths: [], ignored: [], complete: true)
    case nil: break
    }
  }
}
