import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

@Suite struct FileIconTests {
  @Test func specialNamesTakePrecedenceOverExtensions() {
    #expect(FileIcon.symbol(forFile: "LICENCE.md") == .scale)
    #expect(FileIcon.symbol(forFile: "Containerfile.local") == .fileTerminal)
    #expect(FileIcon.symbol(forFile: ".env.json") == .fileCog)
    #expect(FileIcon.symbol(forFile: ".gitkeep") == .gitBranch)
    #expect(FileIcon.symbol(forFile: ".gitkeep.txt") == .fileText)
  }

  @Test func fileFamiliesMatchTheDesktop() {
    #expect(FileIcon.symbol(forFile: "image.SVG") == .fileImage)
    #expect(FileIcon.symbol(forFile: "app.d.ts") == .fileCode)
    #expect(FileIcon.symbol(forFile: "notebook.ipynb") == .fileJson)
    #expect(FileIcon.symbol(forFile: "query.sql") == .database)
    #expect(FileIcon.symbol(forFile: "file.unknown") == .file)
    #expect(FileIcon.symbol(forFile: "README") == .file)
  }

  @Test func linksKeepTheirIdentityWhenExpandedOrNamedLikeFiles() {
    let directory = FileNode(directory: "", entry: .init(name: "Sources", kind: .directory))
    let folderLink = FileNode(directory: "", entry: .init(name: "src", kind: .symlink, target: .directory))
    let fileLink = FileNode(directory: "", entry: .init(name: "a.swift", kind: .symlink, target: .file))
    #expect(FileIcon.symbol(for: directory, expanded: false) == .folder)
    #expect(FileIcon.symbol(for: directory, expanded: true) == .folderOpen)
    #expect(FileIcon.symbol(for: folderLink, expanded: true) == .folderSymlink)
    #expect(FileIcon.symbol(for: fileLink, expanded: false) == .fileSymlink)
  }
}
