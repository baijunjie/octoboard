import Testing

@testable import OctoboardClient

@Suite struct FilesChangeTreeTests {
  private typealias X = FilesFixture

  private func items(_ paths: [String], group: String = "unstaged") throws -> [ChangeItem] {
    try paths.map { X.item(try X.modified(group, $0)) }.sorted(by: ChangeItems.ordered)
  }

  private func names(_ rows: [ChangeTreeRow]) -> [String] {
    rows.map { row in
      let indent = String(repeating: " ", count: row.depth)
      switch row.kind {
      case .folder(let folder, let open): return "\(indent)\(folder.name)\(open ? "/" : " (folded)")"
      case .change(let item): return "\(indent)\(item.name)"
      }
    }
  }

  @Test func changesSitUnderTheirFoldersFoldersFirst() throws {
    let list = try items(["README.md", "src/a.swift", "src/ui/b.swift", "docs/c.md", "z.txt"])
    let rows = ChangeTree.rows(ChangeTree.nodes(scope: "unstaged", items: list), collapsed: [])
    #expect(
      names(rows) == [
        "docs/", " c.md", "src/", " ui/", "  b.swift", " a.swift", "README.md", "z.txt",
      ])
  }

  @Test func aChainOfFoldersThatEachHoldOnlyTheNextIsOneRowNamedByTheChain() throws {
    let list = try items(["tools/release/run.sh", "tools/release/notes.md", "tools/x.sh"])
    let nodes = ChangeTree.nodes(scope: "unstaged", items: list)
    #expect(names(ChangeTree.rows(nodes, collapsed: [])) == ["tools/", " release/", "  notes.md", "  run.sh", " x.sh"])
    let chain = try items(["a/b/c/file.txt"])
    #expect(
      names(ChangeTree.rows(ChangeTree.nodes(scope: "unstaged", items: chain), collapsed: [])) == [
        "a/b/c/", " file.txt",
      ])
    guard case .folder(let folder) = ChangeTree.nodes(scope: "unstaged", items: chain)[0] else {
      Issue.record("not a folder")
      return
    }
    #expect(folder.path == "a/b/c" && folder.key == "dir:unstaged:a/b/c")
  }

  @Test func aFoldedFolderKeepsItsRowAndLosesWhatIsUnderIt() throws {
    let list = try items(["src/a.swift", "src/ui/b.swift", "z.txt"])
    let nodes = ChangeTree.nodes(scope: "unstaged", items: list)
    let rows = ChangeTree.rows(nodes, collapsed: [ChangeTree.folderKey(scope: "unstaged", path: "src")])
    #expect(names(rows) == ["src (folded)", "z.txt"])
    // The same folder under another section or another commit is its own.
    #expect(
      names(
        ChangeTree.rows(
          ChangeTree.nodes(scope: "staged", items: list),
          collapsed: [ChangeTree.folderKey(scope: "unstaged", path: "src")]
        )
      ).first == "src/")
  }

  @Test func theScopesLeaveOutFoldedSectionsAndCommitsAndTheReachCountsTheFoldersOfTheRest() throws {
    let staged = try items(["a/x.txt", "b/c/y.txt"], group: "staged")
    let unstaged = try items(["d/z.txt"])
    let groups = ChangeSectionGroup.groups(staged + unstaged)
    let scopes = ChangeTree.scopes(of: groups, byCommit: false, collapsedSections: [], collapsedCommits: [])
    #expect(scopes.map(\.name) == ["staged", "unstaged"])
    var reach = ChangeTree.reach(scopes, collapsed: [])
    // `b/c` is one chain.
    #expect(reach.keys == ["dir:staged:a", "dir:staged:b/c", "dir:unstaged:d"])
    #expect(reach.anyOpen)
    reach = ChangeTree.reach(scopes, collapsed: Set(reach.keys))
    #expect(!reach.anyOpen)
    let folded = ChangeTree.scopes(of: groups, byCommit: false, collapsedSections: [.staged], collapsedCommits: [])
    #expect(folded.map(\.name) == ["unstaged"])
    #expect(ChangeTree.reach(folded, collapsed: []).keys == ["dir:unstaged:d"])
  }

  @Test func folderRowsNestedUnderAFoldedFolderAreNotOpenOnScreen() throws {
    let list = try items(["src/ui/b.swift"])
    let scope = ChangeTree.Scope(name: "unstaged", items: list, depth: 0)
    // `src/ui` is one chain: folding it leaves no open folder on screen.
    let key = ChangeTree.folderKey(scope: "unstaged", path: "src/ui")
    #expect(ChangeTree.reach([scope], collapsed: [key]).anyOpen == false)
    #expect(ChangeTree.reach([scope], collapsed: []).anyOpen)
  }
}
