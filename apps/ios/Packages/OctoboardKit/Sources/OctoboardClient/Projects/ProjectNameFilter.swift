import Foundation
import OctoboardProtocol

/// The keyword filter over the projects offered in configuration export.
public enum ProjectNameFilter {
  /// The projects whose name contains `text`, ignoring case and the text's surrounding spaces; every project while
  /// the text is empty. The order is kept.
  public static func matching(_ projects: [ControlOutput.Project], _ text: String) -> [ControlOutput.Project] {
    let needle = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !needle.isEmpty else { return projects }
    return projects.filter { $0.name.range(of: needle, options: .caseInsensitive) != nil }
  }
}
