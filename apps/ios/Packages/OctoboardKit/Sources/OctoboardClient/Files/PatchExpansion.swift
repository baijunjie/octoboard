import Foundation

/// Reading the lines of a change's whole bodies (`read_project_change_bodies`), which a diff's collapsed lines are
/// filled in from (`DiffExpansion`).
public enum PatchExpansion {
  /// The lines of a body, split as the viewer splits them: at `\n`, a `\r` before it dropped, no empty last line.
  static func lines(_ text: String) -> [String] {
    var result = text.replacingOccurrences(of: "\r\n", with: "\n").split(
      separator: "\n", omittingEmptySubsequences: false
    ).map(String.init)
    if result.last == "" { result.removeLast() }
    return result
  }
}
