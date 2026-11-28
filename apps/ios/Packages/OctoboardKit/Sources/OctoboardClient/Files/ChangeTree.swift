import Foundation

/// A folder of the change list grouped by folder: the folder, or a chain of folders that each hold nothing but the
/// next, with what is under it.
public struct ChangeFolder: Equatable, Sendable {
  /// The row's identity, `dir:<scope>:<path>`: a section, or one commit of the committed section, whose folders are its
  /// own, so the same folder under another section or commit keeps its own fold.
  public var key: String
  /// The wire path of the folder (the deepest one of a chain).
  public var path: String
  /// The name as shown: the whole chain, `tools/release`.
  public var name: String
  public var children: [ChangeNode]
}

/// One row of a section in its grouped form: a folder with what is under it, or a change.
public enum ChangeNode: Equatable, Sendable {
  case folder(ChangeFolder)
  case change(ChangeItem)
}

/// A row of the grouped list on screen.
public struct ChangeTreeRow: Equatable, Sendable, Identifiable {
  public enum Kind: Equatable, Sendable {
    /// A folder, drawn open or folded.
    case folder(ChangeFolder, open: Bool)
    case change(ChangeItem)
  }

  public var id: String
  public var depth: Int
  public var kind: Kind
}

/// The change list grouped by folder ("Flat or grouped by folder" in `docs/product/project-pane-git-change-list.md`;
/// `changeTree` in `packages/ui/src/project-browser/git/changes.ts`).
public enum ChangeTree {
  /// The scope name of a commit's changes, whose folders are its own.
  public static func commitScope(_ commit: String) -> String { "commit:\(commit)" }

  public static func folderKey(scope: String, path: String) -> String { "dir:\(scope):\(path)" }

  private final class Draft {
    let path: String
    let name: String
    var children: [Child] = []

    init(path: String, name: String) {
      self.path = path
      self.name = name
    }
  }

  private enum Child {
    case folder(Draft)
    case change(ChangeItem)
  }

  /// The changes of one scope (already in list order) grouped under their folders: folders before changes at every
  /// level, as the changes' order has them, and a chain of folders that each hold only the next one row.
  public static func nodes(scope: String, items: [ChangeItem]) -> [ChangeNode] {
    let root = Draft(path: "", name: "")
    var folders: [String: Draft] = [:]
    for item in items {
      let parts = item.path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
      var parent = root
      for index in 0..<(parts.count - 1) {
        let path = parts[0...index].joined(separator: "/")
        if let held = folders[path] {
          parent = held
        } else {
          let folder = Draft(path: path, name: parts[index])
          folders[path] = folder
          parent.children.append(.folder(folder))
          parent = folder
        }
      }
      parent.children.append(.change(item))
    }
    func node(_ child: Child) -> ChangeNode {
      switch child {
      case .change(let item): return .change(item)
      case .folder(var folder):
        var name = folder.name
        while folder.children.count == 1, case .folder(let only) = folder.children[0] {
          folder = only
          name += "/\(only.name)"
        }
        return .folder(
          ChangeFolder(
            key: folderKey(scope: scope, path: folder.path), path: folder.path,
            name: FilePaths.displayed(name), children: folder.children.map(node)))
      }
    }
    return root.children.map(node)
  }

  /// The rows on screen, top to bottom: a folded folder keeps its own row and loses everything under it.
  public static func rows(_ nodes: [ChangeNode], collapsed: Set<String>, depth: Int = 0) -> [ChangeTreeRow] {
    var rows: [ChangeTreeRow] = []
    for node in nodes {
      switch node {
      case .change(let item):
        rows.append(ChangeTreeRow(id: item.key, depth: depth, kind: .change(item)))
      case .folder(let folder):
        let open = !collapsed.contains(folder.key)
        rows.append(ChangeTreeRow(id: folder.key, depth: depth, kind: .folder(folder, open: open)))
        if open { rows += Self.rows(folder.children, collapsed: collapsed, depth: depth + 1) }
      }
    }
    return rows
  }

  /// A scope of the list that is grouped by itself: a section, or one commit of the committed section.
  public struct Scope: Equatable, Sendable {
    public var name: String
    public var items: [ChangeItem]
    /// Rows under a commit's row sit one level in.
    public var depth: Int
  }

  /// The scopes of the sections on screen, leaving out the sections and commits folded away (their folders keep
  /// their state).
  public static func scopes(
    of groups: [ChangeSectionGroup], byCommit: Bool, collapsedSections: Set<ChangeSection>,
    collapsedCommits: Set<String>
  ) -> [Scope] {
    var result: [Scope] = []
    for group in groups where !collapsedSections.contains(group.section) {
      if group.section == .committed, byCommit, !group.commits.isEmpty {
        for commit in group.commits where !collapsedCommits.contains(commit.commit.commit) {
          result.append(Scope(name: commitScope(commit.commit.commit), items: commit.items, depth: 1))
        }
      } else {
        result.append(Scope(name: group.section.rawValue, items: group.items, depth: 0))
      }
    }
    return result
  }

  /// The folders the button that folds or unfolds every folder reaches: every folder of the scopes on screen, at every
  /// depth, and whether any of them is open on screen (its row shows and it is unfolded), which makes the button fold
  /// them all rather than unfold them.
  public static func reach(_ scopes: [Scope], collapsed: Set<String>) -> (keys: [String], anyOpen: Bool) {
    var keys: [String] = []
    var anyOpen = false
    for scope in scopes {
      for row in rows(nodes(scope: scope.name, items: scope.items), collapsed: []) {
        if case .folder(let folder, _) = row.kind { keys.append(folder.key) }
      }
      for row in rows(nodes(scope: scope.name, items: scope.items), collapsed: collapsed) {
        if case .folder(_, let open) = row.kind, open { anyOpen = true }
      }
    }
    return (keys, anyOpen)
  }
}
