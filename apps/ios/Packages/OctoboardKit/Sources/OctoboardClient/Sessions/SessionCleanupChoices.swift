import Foundation
import OctoboardProtocol

/// The user's choices over the bound branches and worktrees an archive or a deletion would leave (`useBranchCleanup`
/// in the desktop window): the worktrees with uncommitted changes or submodules and the unmerged branches under one
/// choice, the locked worktrees under another. A choice holds for the list it was made over only; a list that changes
/// while the confirmation is open, a session joining the scope, unchecks it again, so nothing the user has not seen
/// listed is taken.
public struct BranchCleanup: Equatable, Sendable {
  public private(set) var items: [ControlOutput.SessionBranchItem]
  private var forceChosenFor: [String]?
  private var lockedChosenFor: [String]?

  public init(items: [ControlOutput.SessionBranchItem]) {
    self.items = items
  }

  /// The items git refuses to remove, which an archive or deletion leaves unless forced.
  public var forcible: [ControlOutput.SessionBranchItem] {
    items.filter { [.uncommittedChanges, .submodules, .unmerged].contains($0.state) }
  }

  /// The locked worktrees, which go only when the user chooses so.
  public var locked: [ControlOutput.SessionBranchItem] {
    items.filter { $0.kind == .worktree && $0.state == .locked }
  }

  /// Whether there is a choice to show.
  public var offered: Bool { !forcible.isEmpty || !locked.isEmpty }

  public var forceRemove: Bool {
    get { !forcible.isEmpty && forceChosenFor == Self.keys(forcible) }
    set { forceChosenFor = newValue ? Self.keys(forcible) : nil }
  }

  public var removeLocked: Bool {
    get { !locked.isEmpty && lockedChosenFor == Self.keys(locked) }
    set { lockedChosenFor = newValue ? Self.keys(locked) : nil }
  }

  /// Whether either choice is made, for a confirmation whose label says it deletes too.
  public var forcing: Bool { forceRemove || removeLocked }

  /// Replaces the listed items with a fresh inspection's answer; a choice survives only over an unchanged list.
  public mutating func update(items: [ControlOutput.SessionBranchItem]) {
    self.items = items
  }

  /// What the request names: `force_remove` for what was chosen, and in `keep` what was listed and left unchosen, each
  /// absent when empty, so a request that names nothing reads as it always did.
  public var choices: (forceRemove: [ControlInput.SessionBranchTarget]?, keep: [ControlInput.SessionBranchTarget]?) {
    let forced = (forceRemove ? forcible : []) + (removeLocked ? locked : [])
    let kept = (forceRemove ? [] : forcible) + (removeLocked ? [] : locked)
    return (
      forced.isEmpty ? nil : Self.targets(forced), kept.isEmpty ? nil : Self.targets(kept)
    )
  }

  /// `items` as a request names them back: as each was shown, so that the daemon goes no further than that. An item of
  /// a kind or in a state of a newer daemon cannot be named, so it is left out and the daemon leaves it as it is.
  public static func targets(_ items: [ControlOutput.SessionBranchItem]) -> [ControlInput.SessionBranchTarget] {
    items.compactMap { item in
      let kind: ControlInput.SessionBranchKind
      switch item.kind {
      case .worktree: kind = .worktree
      case .branch: kind = .branch
      case .unrecognized: return nil
      }
      guard let state = Self.state(item.state) else { return nil }
      return ControlInput.SessionBranchTarget(
        kind: kind, repository: item.repository, branch: item.branch.map { .value($0) } ?? .null,
        path: item.path.map { .value($0) } ?? .null, state: state, uncommitted: item.uncommitted,
        tip: item.tip.map { .value($0) } ?? .null)
    }
  }

  private static func state(_ state: ControlOutput.SessionBranchState) -> ControlInput.SessionBranchState? {
    switch state {
    case .removable: .removable
    case .uncommittedChanges: .uncommittedChanges
    case .submodules: .submodules
    case .unmerged: .unmerged
    case .checkedOut: .checkedOut
    case .locked: .locked
    case .projectFolder: .projectFolder
    case .failed: .failed
    case .unrecognized: nil
    }
  }

  private static func keys(_ items: [ControlOutput.SessionBranchItem]) -> [String] {
    items.map {
      "\($0.kind.rawValue):\($0.repository):\($0.path ?? $0.branch ?? ""):\($0.state.rawValue):\($0.uncommitted)"
    }
  }
}

/// The processes an archive stops, with the choice of keeping any of them running (`useProcessStopping`): each tree
/// starts stopped, and one the user chooses to keep is sent in `keep_process_ids`. A console session offers no keep, so
/// its trees stop whatever is chosen; one the daemon says cannot be kept stays stopped and is never sent, since a keep
/// sent for it would be refused and nothing archived. Choices are held by tree id across inspections.
public struct ProcessStopping: Equatable, Sendable {
  public private(set) var trees: [ControlOutput.ProcessTree]
  private var consoleTrees: Set<String>
  private var kept: Set<String> = []

  /// `isConsoleSession` says whether the session a tree belongs to is a console session.
  public init(trees: [ControlOutput.ProcessTree], isConsoleSession: (String) -> Bool) {
    self.trees = trees
    consoleTrees = Set(trees.filter { $0.sessionId.map(isConsoleSession) ?? false }.map(\.id))
  }

  /// The trees that are stopped whatever is chosen: a console session's.
  public var always: [ControlOutput.ProcessTree] { trees.filter { consoleTrees.contains($0.id) } }

  /// The trees the daemon says cannot be kept.
  public var unkeepable: [ControlOutput.ProcessTree] {
    trees.filter { !consoleTrees.contains($0.id) && !$0.keepable }
  }

  /// The trees the user may choose to keep.
  public var keepable: [ControlOutput.ProcessTree] {
    trees.filter { !consoleTrees.contains($0.id) && $0.keepable }
  }

  public func isKept(_ tree: ControlOutput.ProcessTree) -> Bool { kept.contains(tree.id) && keepable.contains(tree) }

  public mutating func setKept(_ tree: ControlOutput.ProcessTree, _ keep: Bool) {
    if keep { kept.insert(tree.id) } else { kept.remove(tree.id) }
  }

  /// The ids sent in `keep_process_ids`, in the order the trees were listed.
  public var keptIDs: [String] { keepable.filter { kept.contains($0.id) }.map(\.id) }

  /// How many trees the archive stops.
  public var stoppedCount: Int { trees.count - keptIDs.count }

  /// Replaces the trees with a fresh inspection's answer, keeping the choices for the ones still listed.
  public mutating func update(trees: [ControlOutput.ProcessTree], isConsoleSession: (String) -> Bool) {
    self.trees = trees
    consoleTrees = Set(trees.filter { $0.sessionId.map(isConsoleSession) ?? false }.map(\.id))
    kept.formIntersection(trees.map(\.id))
  }

  /// The shared string saying why a tree cannot be kept; a reason this build does not know is said plainly.
  public static func unkeepableMessageKey(_ tree: ControlOutput.ProcessTree) -> String {
    switch tree.unkeepableReason {
    case .agentConsole: "daemon.process_shares_agent_console"
    case .agentCommandGroup: "daemon.process_in_agent_command_group"
    default: "processes.unkeepable"
    }
  }
}
