import Foundation
import OctoboardProtocol

/// Try again on the failure mark of a project whose git check could not find `git` ("Checking again after Git was not
/// found" in `docs/product/project-git-status.md`, ported from the UI's `GitNotFoundMark` and
/// `useGitRetryAnnouncement`). Pure, so the rules are tested on the host.
public enum GitRetry {
  /// The code of a check that found no `git`: the one failure the mark words and remedies on its own.
  public static let binaryNotFoundCode = "binary_not_found"

  /// Where Git is downloaded from, which the remedy links to.
  public static let downloadURL = URL(string: "https://git-scm.com/downloads")!

  /// Whether a badge's failure is a missing `git`, which gets the remedy, the download link and Try again.
  public static func isGitMissing(_ failureCode: String?) -> Bool {
    failureCode == binaryNotFoundCode
  }

  /// The request that has the daemon check `project` once more, looking for a `git` installed since.
  public static func request(_ project: String) -> ControlInput.RequestBody {
    .refreshProjectGitStatus(.init(project: project))
  }

  /// Whether the check a Try again was answered with ended without finding `git` again, the one outcome that is
  /// announced. An answer with no status (the check was abandoned or had not ended in time) says nothing either way.
  public static func isStillMissing(_ reply: ControlOutput.Event) -> Bool {
    guard case .projectGitRechecked(let rechecked) = reply, let status = rechecked.status else { return false }
    return status.repository && status.activity == .idle && status.errorCode == binaryNotFoundCode
  }
}
