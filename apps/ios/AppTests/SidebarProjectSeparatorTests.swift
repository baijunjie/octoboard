import Testing

@testable import OctoboardFeatures

@Suite struct SidebarProjectSeparatorTests {
  @Test func sidebarAddsOnlyTheIndentBeyondTheRowInsets() {
    #expect(SidebarProjectSeparator.project(isFirst: true).sidebarLeadingInset == nil)
    #expect(SidebarProjectSeparator.project(isFirst: false).sidebarLeadingInset == 0)
    #expect(SidebarProjectSeparator.session.sidebarLeadingInset == SidebarProjectSeparator.sessionIndent)
    #expect(SidebarProjectSeparator.siblings.sidebarLeadingInset == SidebarProjectSeparator.sessionIndent)
  }

  @Test func projectBoundaryStartsAtTheFolderOnlyAfterTheFirstProject() throws {
    #expect(SidebarProjectSeparator.project(isFirst: true).leadingInset == nil)
    let inset = try #require(SidebarProjectSeparator.project(isFirst: false).leadingInset)
    #expect(inset == SidebarProjectRow.horizontalInset)
  }

  @Test func ordinarySessionBoundaryStartsAtTheStatusColumn() throws {
    let inset = try #require(SidebarProjectSeparator.session.leadingInset)
    let iconLeading = SidebarProjectSeparator.sessionInsets.leading + SidebarProjectSeparator.sessionIndent
    #expect(abs(inset - iconLeading) < 0.01)
    #expect(inset == 32)
  }

  @Test func onlyAdjacentChildrenOfOneOwnerSkipTheTurnArrow() {
    let owners: [String?] = [nil, nil, "a", "a", "a", "b", "b", nil, "a", nil]
    let separators = owners.indices.map { index in
      SidebarProjectSeparator.session(under: owners[index], previousOwner: index > 0 ? owners[index - 1] : nil)
    }
    #expect(
      separators == [
        .session, .session, .session, .siblings, .siblings, .session, .siblings, .session, .session, .session,
      ])
  }
}
