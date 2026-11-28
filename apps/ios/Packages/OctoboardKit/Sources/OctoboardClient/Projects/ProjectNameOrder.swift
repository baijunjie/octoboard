import Foundation
import OctoboardProtocol

extension ControlOutput.Project {
  /// Whether this project is listed before `other` by name, as the project lists order names (numbers by value, case
  /// and accents alike), a project of the same name by id.
  public func isNamedBefore(_ other: ControlOutput.Project) -> Bool {
    let byName = name.localizedStandardCompare(other.name)
    return byName == .orderedSame ? id < other.id : byName == .orderedAscending
  }
}
