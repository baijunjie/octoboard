import Foundation
import OctoboardProtocol

/// The first seven characters of a commit's id, as the lists name commits.
public func shortCommit(_ commit: String) -> String { String(commit.prefix(7)) }

/// A branch list as the client holds it.
public struct BranchList: Equatable, Sendable {
  public var branches: [ControlOutput.BranchInfo]
  /// False when the list was cut at a budget.
  public var complete: Bool
  /// False when the upstream lookup gave up, so the main working copy's branch may lack an upstream it has.
  public var upstreamsComplete: Bool
  /// The remote default branch, for the main working copy's branch with no upstream.
  public var defaultBranch: ControlOutput.UpstreamInfo?

  public init(
    branches: [ControlOutput.BranchInfo], complete: Bool = true, upstreamsComplete: Bool = true,
    defaultBranch: ControlOutput.UpstreamInfo? = nil
  ) {
    self.branches = branches
    self.complete = complete
    self.upstreamsComplete = upstreamsComplete
    self.defaultBranch = defaultBranch
  }

  public init(_ reply: ControlOutput.Event.ProjectBranches) {
    self.init(
      branches: reply.branches, complete: reply.complete, upstreamsComplete: reply.upstreamsComplete ?? true,
      defaultBranch: reply.defaultBranch)
  }

  /// The commit the list has branch `name` at, or the remote-tracking branch `name` when `remote`.
  public func tip(of name: String, remote: Bool) -> String? {
    if !remote { return branches.first { $0.name == name }?.commit }
    if defaultBranch?.name == name { return defaultBranch?.commit }
    return branches.first { $0.upstream?.name == name }?.upstream?.commit
  }

  /// The branch `session` is responsible for: of those whose origin names it, the one it became responsible for last.
  public func branch(of session: String) -> String? {
    branches.filter { $0.origin?.responsibleSession == session }
      .max { ($0.origin?.responsibleSince ?? 0) < ($1.origin?.responsibleSince ?? 0) }?.name
  }
}

/// What the Changes view reads for a branch, from the repository's worktrees ("The branch selector" in
/// `docs/product/project-pane-git-mode.md` and "Committed changes" in `docs/product/project-pane-git-change-list.md`).
public struct GitScope: Equatable, Sendable {
  /// What the branch has committed, as a comparison.
  public enum Committed: Equatable, Sendable {
    /// No branch, or one with no commit yet: nothing is compared.
    case none
    /// The main working copy is on no branch: the commits cannot be compared.
    case noBase
    /// Compared with `base`: the main working copy's branch, or for that branch itself a remote-tracking branch
    /// (`remote`) or nothing (`empty`, its whole history).
    case compare(base: String, kind: BaseKind, branch: String)
  }

  public enum BaseKind: Equatable, Sendable {
    case local
    case remote
    case empty
  }

  /// The branch checked out in the worktree holding the project's directory: what the view follows by default.
  public var ownBranch: String?
  /// The branch shown: the one chosen, else `ownBranch`.
  public var branch: String?
  /// The worktree that has it checked out, where its uncommitted changes are.
  public var holder: ControlOutput.WorktreeInfo?
  /// Its id for a request; nil for the worktree holding the project's directory, or when there is none.
  public var holderID: String?
  public var committed: Committed

  public init(git: ControlOutput.GitSourceInfo?, chosen: String?, branches: BranchList?) {
    ownBranch = git?.worktrees.first { $0.id == git?.worktree }?.branch
    branch = chosen ?? ownBranch
    holder = branch.flatMap { branch in git?.worktrees.first { $0.branch == branch } }
    if let holder, let git, holder.id != git.worktree { holderID = holder.id }
    let main = git?.worktrees.first { $0.main }
    let baseBranch = main?.branch
    let holderUnborn = holder.map { $0.head == nil } ?? false
    let unborn = baseBranch != nil && (holderUnborn || main?.head == nil)
    committed = Self.committed(branch, baseBranch, unborn: unborn, branches)
  }

  private static func committed(_ branch: String?, _ baseBranch: String?, unborn: Bool, _ branches: BranchList?)
    -> Committed
  {
    guard let branch, !unborn else { return .none }
    guard let baseBranch else { return .noBase }
    if baseBranch != branch { return .compare(base: baseBranch, kind: .local, branch: branch) }
    guard let branches else { return .none }
    // A list lacking the branch says nothing of it: it is not listed while it has no commit.
    guard let listed = branches.branches.first(where: { $0.name == branch }) else { return .none }
    if let remote = listed.upstream ?? branches.defaultBranch {
      return .compare(base: remote.name, kind: .remote, branch: branch)
    }
    // A lookup that gave up says nothing of the branch having none.
    return branches.upstreamsComplete ? .compare(base: "", kind: .empty, branch: branch) : .none
  }

  /// Whether `branch` is one the repository no longer has: a complete branch list lacks it. A branch checked out in
  /// a worktree with no commit yet is not in any list and is not gone.
  public static func isGone(_ branch: String?, branches: BranchList?, holder: ControlOutput.WorktreeInfo?) -> Bool {
    guard let branch, let branches, branches.complete else { return false }
    if let holder, holder.head == nil { return false }
    return !branches.branches.contains { $0.name == branch }
  }
}

/// What a branch list read since a comparison says of its branches ("A branch that goes away" in
/// `docs/product/project-pane-git-change-list.md`).
public struct ComparisonNews: Equatable, Sendable {
  /// A branch is now at another commit: the comparison is made again at the commits they are at now.
  public var moved: Bool
  /// The branches a complete list no longer has.
  public var gone: [String]

  public init(_ branches: BranchList, left: ControlOutput.ComparisonEndpoint, right: ControlOutput.ComparisonEndpoint) {
    var moved = false
    var gone: [String] = []
    for endpoint in [left, right] where endpoint.empty != true {
      let now = branches.tip(of: endpoint.branch, remote: endpoint.remote == true)
      if let now, now != endpoint.commit {
        moved = true
      } else if now == nil, endpoint.remote != true, branches.complete, !gone.contains(endpoint.branch) {
        gone.append(endpoint.branch)
      }
    }
    // A comparison with a branch gone is not made again: it would fail for the missing one.
    self.moved = moved && gone.isEmpty
    self.gone = gone
  }
}
