import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func project(_ name: String, id: String? = nil) throws -> ControlOutput.Project {
  try JSONDecoder().decode(
    ControlOutput.Project.self, from: Data(F.frame(F.project(id: id ?? name, workspace: "c1", name: name)).utf8))
}

@Suite struct ProjectNameFilterTests {
  private func names(_ text: String) throws -> [String] {
    let projects = try ["App", "Backend API", "docs"].map { try project($0) }
    return ProjectNameFilter.matching(projects, text).map(\.name)
  }

  @Test func anEmptyFilterListsEveryProject() throws {
    #expect(try names("") == ["App", "Backend API", "docs"])
    #expect(try names("   ") == ["App", "Backend API", "docs"])
  }

  @Test func theTextIsContainedInTheNameIgnoringCaseAndSurroundingSpaces() throws {
    #expect(try names("  AP ") == ["App", "Backend API"])
    #expect(try names("DOC") == ["docs"])
  }

  @Test func nothingMatchingLeavesNoProject() throws {
    #expect(try names("zzz").isEmpty)
  }
}
