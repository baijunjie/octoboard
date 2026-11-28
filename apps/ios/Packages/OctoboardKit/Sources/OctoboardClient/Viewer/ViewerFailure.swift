import Foundation
import OctoboardProtocol

/// Why a file could not be shown, kept with what is on screen so it can be worded ("Failures shown on the screen" in
/// `docs/product/error-alerts.md`): none of these opens an error alert.
public enum ViewerFailure: Equatable, Sendable {
  /// The daemon refused the read.
  case daemon(DaemonError)
  /// The reply could not be read.
  case unreadable

  /// The shared key of the viewer's own sentence for the refusal of a read of the file at `path` (`viewerErrorKey`),
  /// nil when the app has no sentence of its own for it. A refusal about another path (a parent folder, say) has none,
  /// since the sentences speak of "this file".
  public func summaryKey(path: String) -> String? {
    guard case .daemon(let error) = self, error.params["path"] == path else { return nil }
    switch error.code {
    case "invalid_path": return "viewer.error.invalidPath"
    case "file_not_found": return "viewer.error.fileNotFound"
    case "outside_scope": return "viewer.error.outsideScope"
    case "source_changed": return "viewer.error.sourceChanged"
    case "unsupported_file_type":
      return error.params["file_type"] == "unmerged" ? "viewer.error.unmerged" : "viewer.error.unsupportedFileType"
    case "permission_denied":
      return error.params["detail"]?.isEmpty == false ? "viewer.error.permissionDenied.summary" : nil
    default: return nil
    }
  }

  /// What the system said, which the sentence leaves out and the screen shows apart as raw text.
  public var detail: String? {
    guard case .daemon(let error) = self, ["permission_denied", "path_link_refused"].contains(error.code) else {
      return nil
    }
    return error.params["detail"].flatMap { $0.isEmpty ? nil : $0 }
  }

  /// The shared key of the remedy a path link's refusal offers here: finding the file in the project's files for a path
  /// in more than one worktree (`pathLinkRecovery` in `errorRecovery.ts`). The desktop's other remedies act on the
  /// daemon's machine, which the phone does not.
  public var pathLinkRefusalRemedy: String? {
    guard case .daemon(let error) = self, error.code == "path_link_refused", error.params["cause"] == "ambiguous"
    else { return nil }
    return "error.recovery.pathLinkAmbiguous"
  }
}
