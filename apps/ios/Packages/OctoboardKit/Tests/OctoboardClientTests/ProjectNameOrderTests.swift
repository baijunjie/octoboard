import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func project(_ name: String, id: String? = nil) throws -> ControlOutput.Project {
  try JSONDecoder().decode(
    ControlOutput.Project.self, from: Data(F.frame(F.project(id: id ?? name, workspace: "c1", name: name)).utf8))
}

@Suite struct ProjectNameOrderTests {
  @Test func projectsAreOrderedByNameAndAProjectOfTheSameNameById() throws {
    let listed = try [
      project("item 10"), project("Item 2"), project("alpha", id: "b"), project("alpha", id: "a"),
    ]
    #expect(listed.sorted { $0.isNamedBefore($1) }.map(\.id) == ["a", "b", "Item 2", "item 10"])
  }
}
