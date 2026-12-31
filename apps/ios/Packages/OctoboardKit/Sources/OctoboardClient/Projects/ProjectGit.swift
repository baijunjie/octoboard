import Foundation
import OctoboardProtocol

/// What a project row's git badge shows of a `GitStatus`, ported from the UI's `GitBadge` and `gitStatusLabel`: the
/// glyph, the branch, how far the branch is from its upstream, and whether a failed check stands in for the idle
/// glyph. Pure, so the rules are tested on the host; the view words it.
public struct GitBadgeModel: Equatable, Sendable {
  public enum Glyph: Equatable, Sendable {
    case branch
    /// A detached `HEAD`, told apart from a branch without reading the name.
    case detached
    case checking
    /// A pull or a push is running.
    case working
    /// The last check or pull failed: a mark that opens the reason.
    case failed
  }

  /// The phrase that names the branch itself: a shared message key and the branch it takes, if any.
  public struct Phrase: Equatable, Sendable {
    public var key: String
    public var branch: String?
  }

  public var glyph: Glyph
  public var phrase: Phrase?
  public var branch: String?
  public var ahead: Int
  public var behind: Int
  public var pushing: Bool
  public var pulling: Bool
  /// Git's or the system's own text of the failure shown.
  public var failure: String?
  /// The code the daemon gave the failure, for the ones that have a remedy (`binary_not_found`).
  public var failureCode: String?
  /// A freshly initialised repository, which has no branch and no error yet.
  public var noCommitsYet: Bool

  /// The badge of `status`; nil while there is none or the project is not a git repository.
  public init?(_ status: ControlOutput.GitStatus?) {
    guard let status, status.repository else { return nil }
    branch = status.branch
    ahead = status.ahead
    behind = status.behind
    pushing = status.activity == .pushing
    pulling = status.activity == .pulling
    noCommitsYet = status.branch == nil && status.activity == .idle && status.error == nil
    let failed = status.error != nil && status.activity == .idle
    failure = failed ? status.error : nil
    failureCode = failed ? status.errorCode : nil
    switch status.activity {
    case .idle: glyph = failed ? .failed : (status.detached ? .detached : .branch)
    case .checking: glyph = .checking
    default: glyph = .working
    }
    phrase = Self.phrase(status)
  }

  /// Which phrase names the branch itself, by activity and whether the branch is known; none for a failed read, whose
  /// mark already says so.
  private static func phrase(_ status: ControlOutput.GitStatus) -> Phrase? {
    let known = status.branch
    switch status.activity {
    case .pushing:
      return known.map { Phrase(key: "sidebar.git.pushing", branch: $0) } ?? Phrase(key: "sidebar.git.pushingUnknown")
    case .checking:
      return known.map { Phrase(key: "sidebar.git.checking", branch: $0) } ?? Phrase(key: "sidebar.git.checkingUnknown")
    case .pulling:
      return known.map { Phrase(key: "sidebar.git.pulling", branch: $0) } ?? Phrase(key: "sidebar.git.pullingUnknown")
    default:
      if let known {
        return Phrase(key: status.detached ? "sidebar.git.detachedBranch" : "sidebar.git.branch", branch: known)
      }
      return status.error == nil ? Phrase(key: "sidebar.git.noCommitsYet") : nil
    }
  }
}

extension GitBadgeModel.Phrase {
  init(key: String) { self.init(key: key, branch: nil) }
}

/// What a manual pull ended with, as the notice or question that follows it.
public enum PullResult: Equatable, Sendable {
  case upToDate
  case pulled
  /// The branch diverged from its upstream: pulling needs a merge commit, which the user confirms first.
  case needsMerge(ahead: Int, behind: Int)

  public init(_ outcome: ControlOutput.PullOutcome) {
    switch outcome {
    case .upToDate: self = .upToDate
    case .needsMerge(let merge): self = .needsMerge(ahead: merge.ahead, behind: merge.behind)
    default: self = .pulled
    }
  }

  /// The shared message of the notice for a pull that changed nothing or pulled; nil for one that needs a merge.
  public var noticeKey: String? {
    switch self {
    case .upToDate: "sidebar.project.pullUpToDate"
    case .pulled: "sidebar.project.pulled"
    case .needsMerge: nil
    }
  }
}

/// The requests of a project's git actions and the titles of their refusals.
public enum ProjectGit {
  /// Why a project's current branch cannot be pulled, by its git status (`pullBlockOf` in the desktop window's
  /// `sidebar/menus.tsx`).
  public enum PullBlock: Equatable, Sendable {
    /// `HEAD` is detached: there is no branch to pull.
    case detached
    /// The branch has no upstream to pull from.
    case noUpstream

    /// The shared message saying it, which a disabled Pull gives.
    public var messageKey: String {
      switch self {
      case .detached: "sidebar.project.pullDetached"
      case .noUpstream: "sidebar.project.pullNoUpstream"
      }
    }
  }

  /// What keeps Pull from being offered by `status`; nothing is said of a status not read yet (no branch), and the
  /// daemon's refusal still answers a pull asked on a status gone stale.
  public static func pullBlock(_ status: ControlOutput.GitStatus?) -> PullBlock? {
    guard let status, status.repository else { return nil }
    if status.detached { return .detached }
    return status.branch != nil && status.upstream == nil ? .noUpstream : nil
  }

  public static func pull(_ project: String, merge: Bool? = nil) -> ControlInput.RequestBody {
    .pullProjectBranch(.init(project: project, merge: merge))
  }

  public static func push(_ project: String) -> ControlInput.RequestBody {
    .pushProjectBranch(.init(project: project))
  }

  public static func switchBranch(_ project: String, to branch: String) -> ControlInput.RequestBody {
    .switchProjectBranch(.init(project: project, branch: branch))
  }

  public static func restoreChanges(_ project: String, expectedPath: String? = nil) -> ControlInput.RequestBody {
    .restoreProjectChanges(.init(project: project, expectedPath: expectedPath))
  }

  /// A browse request: served on its own lane, so it goes through `DeviceClient.request(_:askedByPerson:)`.
  public static func listBranches(_ project: String) -> ControlInput.BrowseBody {
    .listProjectBranches(.init(project: project))
  }

  /// A refusal of a pull that needs a merge and was confirmed: only a conflict ends the dialog.
  public static let mergeConflictCode = "pull_merge_conflict"
}
