import Foundation
import OctoboardProtocol

/// The slots the Files panel's browse requests go in ("Browse requests" in `apps/daemon/PROTOCOL.md`): a newer
/// request in a slot supersedes the older, so each list that shows one result at a time has its own.
public enum FilesSlot {
  public static func list(_ project: String, _ what: String) -> String { "list:\(project):\(what)" }
  public static let contentSearch = "content-search"
  /// A fresh slot for one viewer's reads (a file viewer's, a change viewer's): a newer read of the same viewer
  /// supersedes its older one, never another viewer's read, which would be left loading.
  public static func viewer() -> String { "viewer:\(UUID().uuidString)" }
}

/// The browse requests of the Files panel and the replies that answer them.
public enum FilesRequests {
  public static func source(_ project: String) -> ControlInput.BrowseBody {
    .getProjectSource(.init(project: project))
  }

  public static func list(_ project: String, worktree: String? = nil, path: String) -> ControlInput.BrowseBody {
    .listProjectDir(.init(project: project, worktree: worktree, path: path))
  }

  public static func searchFiles(_ project: String, query: String, includeIgnored: Bool) -> ControlInput.BrowseBody {
    .searchProjectFiles(.init(project: project, query: query, includeIgnored: includeIgnored ? true : nil))
  }

  public static func changes(_ project: String, worktree: String?) -> ControlInput.BrowseBody {
    .listProjectChanges(.init(project: project, worktree: worktree))
  }

  public static func branches(_ project: String) -> ControlInput.BrowseBody {
    .listProjectBranches(.init(project: project))
  }

  public static func compare(
    _ project: String, left: String, kind: GitScope.BaseKind, right: String
  ) -> ControlInput.BrowseBody {
    .compareProjectBranches(
      .init(
        project: project, left: left, leftRemote: kind == .remote ? true : nil,
        leftEmpty: kind == .empty ? true : nil, right: right))
  }

  public static func commits(_ project: String, base: String, tip: String) -> ControlInput.BrowseBody {
    .listProjectCommits(.init(project: project, base: base, tip: tip))
  }

  public static func readFile(_ target: ChangeReads.FileSource, project: String) -> ControlInput.BrowseBody {
    .readProjectFile(.init(project: project, worktree: target.worktree, path: target.path, from: target.from))
  }
}
