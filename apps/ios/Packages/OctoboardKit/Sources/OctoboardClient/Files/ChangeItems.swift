import Foundation
import OctoboardProtocol

/// A section of the change list: one of a worktree's change groups, the paths in conflict, or what a branch has
/// committed since it forked.
public enum ChangeSection: String, CaseIterable, Sendable {
  case conflicted
  case staged
  case unstaged
  case untracked
  case committed

  /// The shared message of the section's heading.
  public var headingKey: String { "git.group.\(rawValue)" }
}

/// What a change is, as the status letter of its row says.
public enum ChangeStatus: Equatable, Sendable {
  case added
  case modified
  case deleted
  case renamed
  case typeChanged
  case untracked
  case conflicted

  public var letter: String {
    switch self {
    case .added: "A"
    case .modified: "M"
    case .deleted: "D"
    case .renamed: "R"
    case .typeChanged: "T"
    case .untracked: "U"
    case .conflicted: "C"
    }
  }

  /// The shared message that names the status in words, as a row's accessible name says it.
  public var key: String {
    switch self {
    case .added: "git.status.added"
    case .modified: "git.status.modified"
    case .deleted: "git.status.deleted"
    case .renamed: "git.status.renamed"
    case .typeChanged: "git.status.typeChanged"
    case .untracked: "git.status.untracked"
    case .conflicted: "git.status.conflicted"
    }
  }

  /// The shared message of the tag the viewer's title carries.
  public var tagKey: String {
    switch self {
    case .added: "viewer.change.added"
    case .modified: "viewer.change.modified"
    case .deleted: "viewer.change.deleted"
    case .renamed: "viewer.change.renamed"
    case .typeChanged: "viewer.change.typeChanged"
    case .untracked: "viewer.change.untracked"
    case .conflicted: "viewer.change.conflicted"
    }
  }
}

/// A commit whose changes the committed section lists, as the commit list named it.
public struct CommitRef: Equatable, Hashable, Sendable {
  public var commit: String
  /// Its first parent, which its changes are against; nil for a commit with no parent.
  public var parent: String?
  public var subject: String
}

/// One row of the change list.
public struct ChangeItem: Equatable, Sendable, Identifiable {
  /// The change's identity: its section and both of its sides, and the commit for one commit's change.
  public var key: String
  public var section: ChangeSection
  /// Where the change stands in list order: its section's place, and, listed by commit, its commit's.
  public var rank: Int
  /// The commit a change listed by commit is of.
  public var commit: CommitRef?
  public var entry: ControlOutput.ChangeEntry
  /// The wire path the change is named and ordered by: its new side's, or its old side's when the new one is absent
  /// or outside the project.
  public var path: String
  public var status: ChangeStatus
  /// The versions the listing gave, as one string: a listing that changes it has news of the change.
  public var versions: String

  public var id: String { key }
  public var name: String { FilePaths.displayed(FilePaths.baseName(path)) }
  public var folder: String { FilePaths.displayed(FilePaths.parent(path)) }

  public var stats: ControlOutput.LineStats? {
    switch entry {
    case .staged(let change): change.stats
    case .unstaged(let change): change.stats
    case .untracked(let change): change.stats
    case .committed(let change): change.stats
    default: nil
    }
  }

  /// The two sides of a change that has them.
  public var sides: (old: ControlOutput.ChangeSide, new: ControlOutput.ChangeSide)? { ChangeItems.sides(of: entry) }

  /// The kind of the side the path is taken from: a link, a submodule or a file.
  public var pathKind: ControlOutput.SideKind {
    guard let sides else { return .file }
    if case .present(let side) = sides.new { return side.kind }
    if case .present(let side) = sides.old { return side.kind }
    return .file
  }

  /// What a rename names besides the path: where it came from, or went, outside the project.
  public enum RenameDetail: Equatable, Sendable {
    case from(String)
    case fromOutside(String)
    case toOutside(String)
  }

  public var renameDetail: RenameDetail? {
    guard let sides else { return nil }
    switch (sides.old, sides.new) {
    case (.present(let old), .present(let new)) where old.path != new.path: return .from(FilePaths.displayed(old.path))
    case (.outOfScope(let old), .present): return .fromOutside(FilePaths.displayed(old.repositoryPath))
    case (.present, .outOfScope(let new)): return .toOutside(FilePaths.displayed(new.repositoryPath))
    default: return nil
    }
  }

  init(
    key: String, section: ChangeSection, rank: Int, commit: CommitRef? = nil, entry: ControlOutput.ChangeEntry,
    path: String, status: ChangeStatus, versions: String
  ) {
    self.key = key
    self.section = section
    self.rank = rank
    self.commit = commit
    self.entry = entry
    self.path = path
    self.status = status
    self.versions = versions
  }
}

/// The change list's rules: what identifies a change, the order the list shows them in and how a filter narrows them
/// (`packages/ui/src/project-browser/git/changes.ts`).
public enum ChangeItems {
  /// A change of a group this client knows; a newer daemon's group has no heading to stand under.
  private static func isListed(_ entry: ControlOutput.ChangeEntry) -> Bool {
    if case .unrecognized = entry { false } else { true }
  }

  private static func section(_ entry: ControlOutput.ChangeEntry) -> ChangeSection {
    switch entry {
    case .staged: .staged
    case .unstaged: .unstaged
    case .untracked: .untracked
    case .conflicted: .conflicted
    default: .committed
    }
  }

  static func sides(of entry: ControlOutput.ChangeEntry) -> (
    old: ControlOutput.ChangeSide, new: ControlOutput.ChangeSide
  )? {
    switch entry {
    case .staged(let change): (change.old, change.new)
    case .unstaged(let change): (change.old, change.new)
    case .untracked(let change): (change.old, change.new)
    case .committed(let change): (change.old, change.new)
    default: nil
    }
  }

  private static func sideKey(_ side: ControlOutput.ChangeSide) -> String {
    switch side {
    case .present(let side): "p:\(side.path)"
    case .absent: "-"
    case .outOfScope(let side): "o:\(side.repositoryPath)"
    default: "?"
    }
  }

  /// A change's identity: its group and both sides. A path alone is not one: a file staged and changed again is two
  /// changes, and a rename names two paths.
  static func key(_ entry: ControlOutput.ChangeEntry) -> String {
    if case .conflicted(let change) = entry { return "conflicted\u{0}\(change.path)" }
    let group = section(entry).rawValue
    guard let both = sides(of: entry) else { return group }
    return "\(group)\u{0}\(sideKey(both.old))\u{0}\(sideKey(both.new))"
  }

  /// The status of a change from its sides; an untracked file's absent old side is a status of its own.
  static func status(of entry: ControlOutput.ChangeEntry) -> ChangeStatus {
    if case .conflicted = entry { return .conflicted }
    if case .untracked = entry { return .untracked }
    guard let both = sides(of: entry) else { return .modified }
    if case .absent = both.old { return .added }
    if case .absent = both.new { return .deleted }
    if case .present(let old) = both.old, case .present(let new) = both.new {
      if old.kind != new.kind { return .typeChanged }
      if old.path != new.path { return .renamed }
    }
    if case .outOfScope = both.old { return .renamed }
    if case .outOfScope = both.new { return .renamed }
    return .modified
  }

  private static func path(of entry: ControlOutput.ChangeEntry) -> String {
    if case .conflicted(let change) = entry { return change.path }
    guard let both = sides(of: entry) else { return "" }
    if case .present(let side) = both.new { return side.path }
    if case .present(let side) = both.old { return side.path }
    return ""
  }

  private static func versions(_ entry: ControlOutput.ChangeEntry) -> String {
    if case .conflicted(let change) = entry { return change.conflict.rawValue }
    guard let both = sides(of: entry) else { return "" }
    return "\(String(describing: both.old))\u{0}\(String(describing: both.new))"
  }

  static func item(_ entry: ControlOutput.ChangeEntry) -> ChangeItem {
    let group = section(entry)
    return ChangeItem(
      key: key(entry), section: group, rank: ChangeSection.allCases.firstIndex(of: group) ?? 0, entry: entry,
      path: path(of: entry), status: status(of: entry), versions: versions(entry))
  }

  /// Two changes in list order: by section, then by path as the file tree orders paths, then by key, so the order is
  /// total.
  static func ordered(_ a: ChangeItem, _ b: ChangeItem) -> Bool {
    if a.rank != b.rank { return a.rank < b.rank }
    let paths = FilePaths.comparePaths(a.path, b.path)
    if paths != .orderedSame { return paths == .orderedAscending }
    return a.key < b.key
  }

  /// A listing's changes as the list shows them, top to bottom.
  public static func items(_ entries: [ControlOutput.ChangeEntry]) -> [ChangeItem] {
    entries.filter(isListed).map(item).sorted(by: ordered)
  }

  /// A commit list's changes as the list shows them: the committed section's changes by commit, newest commit first,
  /// and within each commit as `items(_:)` orders them. A change's key carries its commit, so a file every commit
  /// changed is a row of each.
  public static func commitItems(_ commits: [ControlOutput.CommitChanges]) -> [ChangeItem] {
    var result: [ChangeItem] = []
    for (index, commit) in commits.enumerated() {
      let ref = CommitRef(commit: commit.commit, parent: commit.parent, subject: commit.subject)
      let items = commit.changes.filter(isListed).map { entry -> ChangeItem in
        var item = Self.item(entry)
        item.key = "commit:\(commit.commit)\u{0}\(item.key)"
        item.section = .committed
        item.rank = ChangeSection.allCases.count + index
        item.commit = ref
        return item
      }
      result += items.sorted(by: ordered)
    }
    return result
  }

  /// The changes whose file name contains `text`, ignoring case and the whitespace around it; all for an empty text.
  /// Only the name is matched, not the folders before it.
  public static func filter(_ items: [ChangeItem], text: String) -> [ChangeItem] {
    let needle = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !needle.isEmpty else { return items }
    return items.filter { $0.name.lowercased().contains(needle) }
  }
}

/// One section of the list as shown: its changes, and under Committed grouped by commit, each commit's.
public struct ChangeSectionGroup: Equatable, Sendable, Identifiable {
  public var section: ChangeSection
  public var items: [ChangeItem]
  /// The commits of the section with their changes, newest first, when it lists them by commit.
  public var commits: [CommitGroup]

  public var id: ChangeSection { section }

  public struct CommitGroup: Equatable, Sendable, Identifiable {
    public var commit: CommitRef
    public var items: [ChangeItem]
    public var id: String { commit.commit }
  }

  /// The sections of `items`, in order, leaving out empty ones except those in `kept`: a section whose failure or
  /// grouping control stays on its heading keeps the heading with no rows.
  public static func groups(_ items: [ChangeItem], kept: Set<ChangeSection> = []) -> [ChangeSectionGroup] {
    var result: [ChangeSectionGroup] = []
    for section in ChangeSection.allCases {
      let own = items.filter { $0.section == section }
      guard !own.isEmpty || kept.contains(section) else { continue }
      var commits: [CommitGroup] = []
      for item in own {
        guard let commit = item.commit else { continue }
        if let index = commits.firstIndex(where: { $0.commit == commit }) {
          commits[index].items.append(item)
        } else {
          commits.append(CommitGroup(commit: commit, items: [item]))
        }
      }
      result.append(ChangeSectionGroup(section: section, items: own, commits: commits))
    }
    return result
  }
}
