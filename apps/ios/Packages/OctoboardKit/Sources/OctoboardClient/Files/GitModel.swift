import Foundation
import Observation
import OctoboardProtocol

/// A worktree's uncommitted changes as the client holds them.
public struct UncommittedChanges: Equatable, Sendable {
  public var head: String?
  public var items: [ChangeItem]
  /// False when the list was cut at a budget.
  public var complete: Bool
}

/// A comparison of two branches as the client holds it: every change in `items` is between exactly `base` and the
/// right commit.
public struct BranchComparison: Equatable, Sendable {
  public var left: ControlOutput.ComparisonEndpoint
  public var right: ControlOutput.ComparisonEndpoint
  public var base: String
  public var items: [ChangeItem]
  public var complete: Bool
  /// When it was accepted, to tell a branch list read since from one read before.
  public var receivedAt: Date

  /// Whether the right branch has commits beyond the fork, which Group by commit lists.
  public var hasCommits: Bool { right.commit != base }
}

/// The commits of a comparison's right branch since the fork, with their changes.
public struct CommitList: Equatable, Sendable {
  public var base: String
  public var tip: String
  public var items: [ChangeItem]
  public var commits: [CommitRef]
  public var complete: Bool
  /// False when only the newest commits are listed.
  public var commitsComplete: Bool
}

/// The Git mode of a project's panel ("Git mode" in `docs/product/project-pane-git-mode.md`): the changes of one local
/// branch, read only. The branch is the one chosen, else the one checked out in the worktree holding the project's
/// directory; its uncommitted changes are read from the worktree that has it checked out, and what it has committed is
/// its comparison with the branch the main working copy has checked out (for that branch itself, with its remote
/// branch). The commits are listed, when asked for, under a row per commit.
@MainActor
@Observable
public final class GitModel {
  public let project: String
  public let source: ProjectSourceModel

  /// The branch the person chose; nil follows the default.
  public private(set) var chosen: String?
  public private(set) var branches: BranchList?
  public private(set) var branchesFailure: BrowseFailure?
  public private(set) var uncommitted: UncommittedChanges?
  public private(set) var uncommittedFailure: BrowseFailure?
  public private(set) var uncommittedLoading = false
  public private(set) var comparison: BranchComparison?
  public private(set) var comparisonFailure: BrowseFailure?
  public private(set) var comparisonLoading = false
  public private(set) var commitList: CommitList?
  public private(set) var commitsFailure: BrowseFailure?
  public private(set) var commitsLoading = false
  /// Whether a refresh the person asked for is out.
  public private(set) var refreshing = false

  /// Whether the Committed section lists its changes under the commits.
  public var byCommit = false {
    didSet { if byCommit != oldValue { Task { await reconcile() } } }
  }
  public var filterVisible = false
  public var filterText = ""
  public var collapsedSections: Set<ChangeSection> = []
  public var collapsedCommits: Set<String> = []
  /// Whether the changes are grouped under their folders rather than one row each; remembered for the project.
  public var byFolder = false {
    didSet {
      if byFolder != oldValue { layouts.setGroupedByFolder(byFolder, device: client.id, project: project) }
    }
  }
  /// The folders folded away (`ChangeFolder.key`), each belonging to its section or commit.
  public var collapsedFolders: Set<String> = []

  @ObservationIgnored private let client: DeviceClient
  @ObservationIgnored private var branchesReadAt: Date?
  @ObservationIgnored private var branchesSentAt: Date?
  /// The selected session being followed, until it is settled.
  @ObservationIgnored private var following: SessionFollow?
  /// The selection last seen: a change of it, even to a session of no use here, makes the next selection of a session
  /// a new one.
  @ObservationIgnored private var selection: String??
  @ObservationIgnored private var readAt: Date?
  /// What the uncommitted list and the comparison and commit lists held were asked for.
  @ObservationIgnored private var uncommittedFor: String?
  @ObservationIgnored private var comparisonFor: String?
  @ObservationIgnored private var commitsFor: String?
  @ObservationIgnored private var rereadingWorktrees = false

  @ObservationIgnored private let layouts: ChangeListLayouts

  public init(
    client: DeviceClient, project: String, source: ProjectSourceModel, layouts: ChangeListLayouts = .shared
  ) {
    self.client = client
    self.project = project
    self.source = source
    self.layouts = layouts
    byFolder = layouts.groupedByFolder(device: client.id, project: project)
  }

  // MARK: What is shown

  public var git: ControlOutput.GitSourceInfo? { source.git }

  /// Whether a branch the person chose is one the repository no longer has.
  private var chosenGone: Bool {
    guard let chosen else { return false }
    let holder = git?.worktrees.first { $0.branch == chosen }
    return GitScope.isGone(chosen, branches: branches, holder: holder)
  }

  public var scope: GitScope {
    GitScope(git: git, chosen: chosenGone ? nil : chosen, branches: branches)
  }

  /// The uncommitted changes then the committed ones, each in order.
  public var items: [ChangeItem] { (uncommitted?.items ?? []) + committedItems }

  /// What the Committed section lists: the commits' changes when grouped by commit and they are in, else the
  /// comparison's.
  public var committedItems: [ChangeItem] {
    if byCommit, hasCommits, let commitList { return commitList.items }
    return comparison?.items ?? []
  }

  /// Whether the comparison has commits beyond the fork, so the grouping control is available.
  public var hasCommits: Bool { comparison?.hasCommits ?? false }

  /// The changes the filter leaves.
  public var shownItems: [ChangeItem] { ChangeItems.filter(items, text: filterText) }

  /// The branches the comparison on screen was made with that a complete branch list no longer has.
  public var goneBranches: [String] {
    guard let comparison, let branches, let readAt = branchesReadAt, readAt > comparison.receivedAt else { return [] }
    return ComparisonNews(branches, left: comparison.left, right: comparison.right).gone
  }

  public func item(key: String) -> ChangeItem? { items.first { $0.key == key } }

  /// The sections and commits on screen with the changes the filter leaves, for grouping by folder.
  public var scopes: [ChangeTree.Scope] {
    ChangeTree.scopes(
      of: ChangeSectionGroup.groups(shownItems), byCommit: byCommit && hasCommits, collapsedSections: collapsedSections,
      collapsedCommits: collapsedCommits)
  }

  /// The changes with a row on screen, top to bottom: those in a folded section, under a folded commit and, grouped by
  /// folder, under a folded folder have none. The viewer moves through these.
  public var visibleItems: [ChangeItem] {
    scopes.flatMap { scope -> [ChangeItem] in
      guard byFolder else { return scope.items }
      return ChangeTree.rows(ChangeTree.nodes(scope: scope.name, items: scope.items), collapsed: collapsedFolders)
        .compactMap { if case .change(let item) = $0.kind { item } else { nil } }
    }
  }

  /// The folders the button folding or unfolding every folder reaches, and whether any is open on screen.
  public var folderReach: (keys: [String], anyOpen: Bool) {
    ChangeTree.reach(scopes, collapsed: collapsedFolders)
  }

  /// Folds every folder in reach when any is open, else unfolds them.
  public func toggleAllFolders() {
    let reach = folderReach
    if reach.anyOpen {
      collapsedFolders.formUnion(reach.keys)
    } else {
      collapsedFolders.subtract(reach.keys)
    }
  }

  /// Where `item` is read from.
  public func origin(of item: ChangeItem) -> ChangeOrigin? {
    if item.section != .committed { return .worktree(scope.holderID) }
    if let commit = item.commit { return .commit(commit) }
    guard let comparison else { return nil }
    return .comparison(left: comparison.left, right: comparison.right, base: comparison.base)
  }

  // MARK: Choosing

  /// Chooses `branch` as the person did, which settles what a followed session set: that is not set over it later.
  public func choose(_ branch: String?) {
    following?.choose()
    select(branch)
  }

  /// Sets `branch`, which is another list: nothing of the previous branch's changes stays.
  private func select(_ branch: String?) {
    guard branch != chosen else { return }
    chosen = branch
    Task { await reconcile() }
  }

  // MARK: Reading

  /// The first time the mode is shown.
  public func start() async {
    if branches == nil || readAt == nil { await refresh() }
  }

  /// Reads the worktrees, the branches, the uncommitted changes, the comparison and, grouped by commit, the commits
  /// again; `askedByPerson` for Refresh and Try again.
  public func refresh(askedByPerson: Bool = false) async {
    if askedByPerson { refreshing = true }
    defer { if askedByPerson { refreshing = false } }
    readAt = Date()
    await withTaskGroup(of: Void.self) { group in
      group.addTask { await self.source.refresh(askedByPerson: askedByPerson) }
      group.addTask { await self.loadBranches(askedByPerson: askedByPerson) }
    }
    await follow(active: true)
    await reconcile(force: true, askedByPerson: askedByPerson)
  }

  /// The periodic read while the mode is shown: the branches and the uncommitted changes, the comparison when a
  /// branch moved.
  public func autoRefresh() async {
    readAt = Date()
    await loadBranches(askedByPerson: false)
    await follow(active: true)
    await reconcile(askedByPerson: false)
    await loadUncommitted(background: true)
  }

  /// The mode came back on screen: read again what is more than a few seconds old.
  public func becameVisible() async {
    guard Date().timeIntervalSince(readAt ?? .distantPast) > FilesModel.catchUpAfter else { return }
    await autoRefresh()
  }

  // MARK: Following the selected session

  /// The session selected in the sidebar changed (or is first seen): selecting one of this project's sessions sets
  /// the branch to the one it is responsible for, once the worktrees and branches have been read since; any other
  /// session, or none, leaves the selector as it is. `active` says the Git mode is on screen.
  public func sessionSelected(_ session: String?, ofProject: Bool, active: Bool) async {
    guard selection != .some(session) else { return }
    selection = .some(session)
    if let session, ofProject {
      following = SessionFollow(session: session)
      await follow(active: active)
    } else {
      following = nil
    }
  }

  /// Takes the next step of following the selected session: asks again for what was read before the selection, sets
  /// the branch once both reads are in, and reads the worktrees once more for a branch none has checked out.
  public func follow(active: Bool) async {
    // Each step either ends the following or waits for a read it started, so a few rounds are all there are.
    for _ in 0..<4 {
      guard var current = following else { return }
      let reading = SessionFollow.Reading(
        sourceSentAt: source.sentAt, inRepository: git != nil,
        checkedOut: Set(git?.worktrees.compactMap(\.branch) ?? []),
        branches: branchesReading)
      let outcome = current.next(reading, active: active)
      following = current
      if let followed = outcome.set { select(followed.branch) }
      guard outcome.refreshSource || outcome.refreshBranches || outcome.retryWorktrees else { return }
      await withTaskGroup(of: Void.self) { group in
        if outcome.refreshSource || outcome.retryWorktrees { group.addTask { await self.source.refresh() } }
        if outcome.refreshBranches { group.addTask { await self.loadBranches(askedByPerson: false) } }
      }
    }
  }

  private var branchesReading: SessionFollow.Branches {
    if let branches, let sent = branchesSentAt { return .loaded(branches, sentAt: sent) }
    return branchesFailure == nil ? .loading : .failed
  }

  private func loadBranches(askedByPerson: Bool) async {
    guard git != nil || source.info == nil else { return }
    let sent = Date()
    let result = await client.fetch(
      FilesRequests.branches(project), slot: FilesSlot.list(project, "branches"),
      askedByPerson: askedByPerson ? true : nil)
    switch result {
    case .success(.projectBranches(let reply)) where reply.project == project:
      branches = BranchList(reply)
      branchesFailure = nil
      branchesReadAt = Date()
      branchesSentAt = sent
    case .success: break
    case .failure(let failure):
      if failure != .connectionLost { branchesFailure = failure }
    case nil: break
    }
  }

  /// Brings the lists in line with what the repository, the branches and the choices say, reading what is missing:
  /// the uncommitted changes of the worktree that has the branch, the comparison, the commits.
  private func reconcile(force: Bool = false, askedByPerson: Bool = false) async {
    if chosenGone { chosen = nil }
    let scope = self.scope
    // The uncommitted changes.
    let wanted = scope.holder.map { _ in scope.holderID ?? "" }
    if wanted != uncommittedFor {
      uncommittedFor = wanted
      uncommitted = nil
      uncommittedFailure = nil
    }
    // The comparison.
    var comparisonKey: String?
    if case .compare(let base, let kind, let branch) = scope.committed {
      comparisonKey = "\(base)\u{0}\(kind)\u{0}\(branch)"
    }
    if comparisonKey != comparisonFor {
      comparisonFor = comparisonKey
      comparison = nil
      comparisonFailure = nil
      commitList = nil
      commitsFor = nil
      commitsFailure = nil
    }
    var reads: [@MainActor @Sendable () async -> Void] = []
    if wanted != nil, force || uncommitted == nil && !uncommittedLoading {
      reads.append { await self.loadUncommitted(background: false, askedByPerson: askedByPerson) }
    }
    if comparisonKey != nil {
      let moved = comparisonMoved
      if force || moved || comparison == nil && comparisonFailure == nil && !comparisonLoading {
        reads.append { await self.loadComparison(background: !force && moved, askedByPerson: askedByPerson) }
      }
    }
    await withTaskGroup(of: Void.self) { group in
      for read in reads { group.addTask { await read() } }
    }
    await loadCommitsIfWanted(force: force, askedByPerson: askedByPerson)
  }

  /// Whether a branch list read after the comparison shows its branches at other commits.
  private var comparisonMoved: Bool {
    guard let comparison, let branches, let readAt = branchesReadAt, readAt > comparison.receivedAt else {
      return false
    }
    return ComparisonNews(branches, left: comparison.left, right: comparison.right).moved
  }

  private func loadUncommitted(background: Bool, askedByPerson: Bool = false) async {
    guard let key = uncommittedFor else { return }
    let worktree = key.isEmpty ? nil : key
    if !background || uncommitted == nil { uncommittedLoading = true }
    defer { uncommittedLoading = false }
    let result = await client.fetch(
      FilesRequests.changes(project, worktree: worktree), slot: FilesSlot.list(project, "changes"),
      askedByPerson: askedByPerson ? true : nil)
    guard key == uncommittedFor else { return }
    switch result {
    case .success(.projectChanges(let reply)) where reply.project == project && reply.worktree == worktree:
      uncommitted = UncommittedChanges(
        head: reply.head, items: ChangeItems.items(reply.changes), complete: reply.complete)
      uncommittedFailure = nil
    case .success: break
    case .failure(let failure) where failure.isWorktreeGone:
      // The worktrees are read again, and the changes then follow the branch to wherever it is checked out.
      uncommitted = nil
      uncommittedFor = nil
      guard !rereadingWorktrees else { return }
      rereadingWorktrees = true
      defer { rereadingWorktrees = false }
      await source.refresh()
      await loadBranches(askedByPerson: false)
      await reconcile()
    case .failure(let failure):
      if failure != .connectionLost { uncommittedFailure = failure }
    case nil: break
    }
  }

  private func loadComparison(background: Bool, askedByPerson: Bool = false) async {
    guard case .compare(let base, let kind, let branch) = scope.committed, let key = comparisonFor else { return }
    if !background && comparison == nil || !background && comparisonFailure != nil { comparisonLoading = true }
    defer { comparisonLoading = false }
    let result = await client.fetch(
      FilesRequests.compare(project, left: base, kind: kind, right: branch),
      slot: FilesSlot.list(project, "comparison"), askedByPerson: askedByPerson ? true : nil)
    guard key == comparisonFor else { return }
    switch result {
    case .success(.projectComparison(let reply))
    where reply.project == project && reply.right.branch == branch && reply.left.branch == (kind == .empty ? "" : base):
      comparison = BranchComparison(
        left: reply.left, right: reply.right, base: reply.base, items: ChangeItems.items(reply.changes),
        complete: reply.complete, receivedAt: Date())
      comparisonFailure = nil
    case .success: break
    case .failure(let failure):
      if failure != .connectionLost { comparisonFailure = failure }
    case nil: break
    }
  }

  /// Lists the commits when grouped by commit, from the same fork and tip as the comparison on screen, and again
  /// whenever the comparison is made at other commits; the list on screen stays until the new one is in.
  private func loadCommitsIfWanted(force: Bool, askedByPerson: Bool) async {
    guard byCommit, let comparison, comparison.hasCommits else { return }
    let key = "\(comparison.base)..\(comparison.right.commit)"
    guard force || key != commitsFor || (commitList == nil && commitsFailure == nil && !commitsLoading) else { return }
    commitsFor = key
    if commitList == nil || commitList?.base != comparison.base || commitList?.tip != comparison.right.commit {
      commitsLoading = true
    }
    defer { commitsLoading = false }
    let result = await client.fetch(
      FilesRequests.commits(project, base: comparison.base, tip: comparison.right.commit),
      slot: FilesSlot.list(project, "commits"), askedByPerson: askedByPerson ? true : nil)
    guard key == commitsFor else { return }
    switch result {
    case .success(.projectCommits(let reply)) where reply.project == project && reply.base == comparison.base:
      commitList = CommitList(
        base: reply.base, tip: reply.tip, items: ChangeItems.commitItems(reply.commits),
        commits: reply.commits.map { CommitRef(commit: $0.commit, parent: $0.parent, subject: $0.subject) },
        complete: reply.complete, commitsComplete: reply.commitsComplete)
      commitsFailure = nil
    case .success: break
    case .failure(let failure):
      if failure != .connectionLost { commitsFailure = failure }
    case nil: break
    }
  }
}
