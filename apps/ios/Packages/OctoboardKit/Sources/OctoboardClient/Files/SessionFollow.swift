import Foundation
import OctoboardProtocol

/// The Git mode following the selected session ("Following the selected session" in
/// `docs/product/project-pane-git-mode.md`; `useSessionBranchFollow` in
/// `packages/ui/src/project-browser/git/`): each selection of one of the project's sessions sets the branch selector
/// once, to the branch the session most recently became responsible for, from what was read after the selection.
public struct SessionFollow: Equatable, Sendable {
  /// How the list of branches stands.
  public enum Branches: Equatable, Sendable {
    case loading
    case failed
    /// Read, with the time the request that read it was sent.
    case loaded(BranchList, sentAt: Date)
  }

  /// What the repository, the worktrees and the branches say, as the model holds them.
  public struct Reading: Sendable {
    /// Whether the source (the worktrees) is loaded, with the time its request was sent, and whether the project is in
    /// a repository.
    public var sourceSentAt: Date?
    public var inRepository: Bool
    /// The branches checked out in the worktrees.
    public var checkedOut: Set<String>
    public var branches: Branches

    public init(sourceSentAt: Date?, inRepository: Bool, checkedOut: Set<String>, branches: Branches) {
      self.sourceSentAt = sourceSentAt
      self.inRepository = inRepository
      self.checkedOut = checkedOut
      self.branches = branches
    }
  }

  /// What to do next.
  public struct Outcome: Equatable, Sendable {
    /// Read the worktrees or the branches again: what is held was read before the selection.
    public var refreshSource = false
    public var refreshBranches = false
    /// Set the selector: to a branch, or (a nil branch) back to its default.
    public var set: Followed?
    /// The worktrees are read once more, the session's branch being checked out in none of those listed.
    public var retryWorktrees = false
  }

  public struct Followed: Equatable, Sendable {
    public var branch: String?
  }

  public let session: String
  /// When the session was selected: only what was read after it counts.
  private let since: Date
  private var sourceSince: Date
  private var asked = false
  private var retried = false
  /// Set once nothing is left to set, or the user has chosen a branch.
  public private(set) var settled = false

  public init(session: String, since: Date = Date()) {
    self.session = session
    self.since = since
    sourceSince = since
  }

  /// The user chose a branch: what the session set is not set over it later.
  public mutating func choose() {
    settled = true
  }

  /// The next step given what is held now; `active` says the Git mode is on screen, which is when what is stale is read
  /// again.
  public mutating func next(_ reading: Reading, active: Bool) -> Outcome {
    var outcome = Outcome()
    guard !settled, let sourceSentAt = reading.sourceSentAt, reading.branches != .loading else { return outcome }
    let freshSource = sourceSentAt > sourceSince
    var freshBranches = true
    if case .loaded(_, let sentAt) = reading.branches { freshBranches = sentAt > since }
    if active, !asked {
      asked = true
      outcome.refreshSource = !freshSource
      outcome.refreshBranches = !freshBranches || reading.branches == .failed
    }
    guard freshSource, freshBranches, reading.inRepository else { return outcome }
    var followed: String?
    if case .loaded(let list, _) = reading.branches { followed = list.branch(of: session) }
    outcome.set = Followed(branch: followed)
    guard let followed else { return outcome }
    if reading.checkedOut.contains(followed) || retried {
      settled = true
    } else {
      retried = true
      sourceSince = Date()
      outcome.retryWorktrees = true
    }
    return outcome
  }
}
