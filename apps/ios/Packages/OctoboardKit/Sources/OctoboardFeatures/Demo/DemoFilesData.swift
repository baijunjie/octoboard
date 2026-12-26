#if DEBUG
  import Foundation

  /// What the demo daemon holds for `p-octoboard`'s Files panel: a small repository (three worktrees, a few branches and
  /// commits) with files of the kinds the panel and the viewer show, and the versions of the files its changes are
  /// between.
  enum DemoRepo {
    static let project = "p-octoboard"
    static func files(in project: String) -> [File] {
      switch project {
      case Self.project: files
      case "p-website": [File(path: "pages/features.md", text: "# Features\n\nManage your sessions from any device.\n")]
      case "p-docs": [File(path: "setup.md", text: "# Setup guide\n\nAdd a device, then open a project.\n")]
      case "p-daemon": [File(path: "profile.md", text: "# Daemon profiling\n\nRecord CPU and memory usage.\n")]
      case "p-notes": [File(path: "reading-list.md", text: "# Reading list\n\n- The Swift Programming Language\n")]
      case "p-infra": [File(path: "runners.yml", text: "runners:\n  - linux\n  - macos\n")]
      default: []
      }
    }

    // MARK: Files

    struct File {
      var path: String
      var text: String?
      var data: Data?
      var ignored = false
      var size: Int { text.map { $0.utf8.count } ?? data?.count ?? 0 }
    }

    /// Every file of the project directory, tracked or not.
    private static let files: [File] = [
      File(path: ".editorconfig", text: "root = true\n\n[*]\nindent_style = space\nindent_size = 2\n"),
      File(path: ".gitignore", text: ".build/\nnode_modules/\n*.log\n"),
      File(path: "LICENSE", text: "MIT License\n\nCopyright (c) Octoboard contributors\n"),
      File(path: "README.md", text: readmeNow),
      File(
        path: "Sources/App/main.swift",
        text:
          "import SwiftUI\n\n@main\nstruct DemoApp: App {\n  var body: some Scene {\n    WindowGroup { SidebarView(projects: [], selection: .constant(nil)) }\n  }\n}\n"
      ),
      File(path: "Sources/Sidebar/SidebarView.swift", text: sidebar[5]),
      File(path: "Sources/Sidebar/SessionRow.swift", text: sessionRow[1]),
      File(path: "Tests/SidebarTests.swift", text: sidebarTests),
      File(path: "docs/guide.md", text: guide[1]),
      File(path: "docs/merge.md", text: mergeConflict),
      File(path: "docs/logo.png", data: png(width: 96, height: 96)),
      File(path: "docs/mark.svg", text: markSVG),
      File(path: "docs/draft.md", text: draft),
      File(path: "docs/history.md", text: history),
      File(path: "scratch/todo.txt", text: "- check the sidebar on a narrow window\n- try the diff in dark mode\n"),
      File(path: "logs/server.log", text: bigLog, ignored: true),
      // Read by `DemoFileRanges`: over the daemon's file budget, so the viewer saves it through ranged reads.
      File(path: DemoFileRanges.path, text: "", ignored: true),
      File(path: ".build/debug/output.o", text: "not really an object file\n", ignored: true),
      File(path: "node_modules/left-pad/index.js", text: "module.exports = (s, n) => s.padStart(n);\n", ignored: true),
    ]

    /// Folders with nothing in them.
    static let emptyFolders = ["scratch/empty"]

    /// Symbolic links: their path, what they resolve to and what that is.
    static let links: [(path: String, target: String)] = [
      ("docs-link", "directory"), ("outside-link", "outside"),
    ]

    static func isIgnored(_ path: String) -> Bool {
      path == ".build" || path.hasPrefix(".build/") || path == "node_modules" || path.hasPrefix("node_modules/")
        || path == "logs" || path.hasPrefix("logs/")
    }

    // MARK: Texts

    static let readmeNow = """
      # Octoboard

      ![Octoboard logo](docs/logo.png)

      **Octoboard** is a board for the *coding agents* working on your projects. See the
      [guide](docs/guide.md) for how to start.

      ## Features

      - Sessions grouped by project
      - A file tree, Find in files and a Git review
      - Reports the agents write for you

      ### Status

      | Area     | State       | Owner  |
      |----------|-------------|--------|
      | Sidebar  | done        | Ada    |
      | Files    | in progress | Grace  |
      | Terminal | planned     | Linus  |

      ## Tasks

      - [x] Read the guide
      - [x] Open a project
      - [ ] Review the changes of a branch
      - [ ] Write a report

      > A quote for the block quote: keep it simple.

      ```swift
      struct Greeting {
        var name: String

        func hello() -> String {
          "Hello, \\(name)!"
        }
      }
      ```

      Inline `code`, a ~~struck~~ word and a line with a [link](https://example.com).

      """

    static let readmeOrigin = readmeNow.replacingOccurrences(
      of: "- Sessions grouped by project\n", with: "- Sessions grouped by project and workspace\n")
    static let readmeWorktree = readmeNow.replacingOccurrences(of: "- [ ] Write a report", with: "- [x] Write a report")

    /// The versions of `SidebarView.swift`: the base of the branch, the three commits, the index and the disk.
    static let sidebar: [String] = {
      let v0 = """
        import SwiftUI

        /// The sidebar: projects and their sessions.
        struct SidebarView: View {
          var projects: [Project]
          var selection: Binding<String?>

          var body: some View {
            List(selection: selection) {
              ForEach(projects) { project in
                Section(project.name) {
                  ForEach(project.sessions) { session in
                    SessionRow(session: session)
                  }
                }
              }
            }
            .listStyle(.sidebar)
          }

          private func title(for project: Project) -> String {
            project.name
          }

          private func count(in project: Project) -> Int {
            project.sessions.count
          }
        }

        """
      let v1 = v0.replacingOccurrences(
        of: "    project.name\n  }\n\n  private func count",
        with: "    \"\\(project.name) (\\(count(in: project)))\"\n  }\n\n  private func count")
      let v2 = v1.replacingOccurrences(of: "Section(project.name)", with: "Section(title(for: project))")
        .replacingOccurrences(
          of: "    .listStyle(.sidebar)\n", with: "    .listStyle(.sidebar)\n    .navigationTitle(\"Sessions\")\n")
      let v3 = v2.replacingOccurrences(
        of: "  var selection: Binding<String?>\n",
        with: "  var selection: Binding<String?>\n  var showsArchived = false\n"
      )
      .replacingOccurrences(
        of: "    project.sessions.count\n",
        with: "    project.sessions.filter { showsArchived || !$0.archived }.count\n")
      let v4 = v3.replacingOccurrences(of: "import SwiftUI\n", with: "import OctoboardClient\nimport SwiftUI\n")
      let v5 = v4.replacingOccurrences(
        of: ".navigationTitle(\"Sessions\")", with: ".navigationTitle(\"Sessions and workspaces\")"
      )
      .replacingOccurrences(
        of: "/// The sidebar: projects and their sessions.\n",
        with: "/// The sidebar: projects, their sessions and the workspaces.\n")
      return [v0, v1, v2, v3, v4, v5]
    }()

    static let sessionRow: [String] = {
      let s0 = """
        import SwiftUI

        struct SessionRow: View {
          var session: Session

          var body: some View {
            HStack {
              Circle().fill(.green).frame(width: 8, height: 8)
              Text(session.title)
            }
          }
        }

        """
      if StoreDemo.report != nil {
        let row = """
          import SwiftUI

          struct SessionRow: View {
            var session: Session

            var body: some View {
              HStack {
                Circle()
                  .fill(.green)
                  .frame(width: 8, height: 8)

                VStack(alignment: .leading) {
                  Text(session.title)
                    .font(.headline)
                    .lineLimit(1)

                  Text(session.branch)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
                Spacer()

                if session.isPinned {
                  Image(systemName: "pin")
                    .foregroundStyle(.blue)
                }
              }
              .padding(.vertical, 6)
              .contentShape(Rectangle())
            }
          }

          """
        return [s0, row]
      }
      let s1 = s0.replacingOccurrences(of: "Text(session.title)", with: "Text(session.title).lineLimit(1)")
      return [s0, s1]
    }()

    static let rowOld = """
      import SwiftUI

      struct Row: View {
        var session: Session

        var body: some View {
          Text(session.title)
        }
      }

      """

    static let sidebarTests = """
      import Testing

      @Suite struct SidebarTests {
        @Test func groupsSessionsByProject() {
          #expect(true)
        }
      }

      """

    static let guide: [String] = {
      let g0 = """
        # Guide

        1. Add a project.
        2. Start a session.
        3. Watch the agent work.

        """
      let g1 = g0.replacingOccurrences(
        of: "3. Watch the agent work.\n", with: "3. Watch the agent work.\n4. Review what it changed.\n")
      return [g0, g1]
    }()

    static let notes = "Remember to rename the sidebar.\nAsk about the colours.\nDrop the old icon.\n"

    static let mergeConflict = """
      # Merge notes

      <<<<<<< HEAD
      The sidebar groups sessions by project.
      =======
      The sidebar groups sessions by workspace.
      >>>>>>> feat/files

      Both are fine for now.

      """

    /// A text file past 600 KiB, which the daemon answers in parts.
    static let bigLog: String = {
      var lines: [String] = []
      lines.reserveCapacity(8_000)
      for index in 1...8_000 {
        let second = index % 60
        let level = index % 17 == 0 ? "WARN " : "INFO "
        lines.append(
          "2026-11-20T05:\(String(format: "%02d", (index / 60) % 60)):\(String(format: "%02d", second)).000Z \(level) session s-\(index % 40) handled request \(index) in \(index % 97) ms"
        )
      }
      return lines.joined(separator: "\n") + "\n"
    }()

    // MARK: Git

    static let baseCommit = "4f2a9c1e7b3d5a60918273645f1e2d3c4b5a6978"
    static let c1 = "5d1e0a97c4b3825f6e7d8c9b0a1f2e3d4c5b6a79"
    static let c2 = "7a9c3e5b1d2f4a6c8e0b2d4f6a8c0e1b3d5f7a92"
    static let c3 = "9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a291807"
    static let mainTip = "2b4d6f8a0c1e3a5b7d9f1b3d5f7a9c0e2b4d6f81"
    static let originMain = "0c9b8a7f6e5d4c3b2a1908f7e6d5c4b3a2910fed"
    static let otherTip = "6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b"

    /// A Markdown file long enough to be laid out lazily, piece by piece (`MarkdownView.eagerPieces`).
    static let history: String = {
      let paragraph = String(
        repeating: "The board kept every session of the project in view while the agents worked through the plan. ",
        count: 18)
      return "# History\n\nHow the project came to be.\n\n"
        + (1...12).map { "## Chapter \($0)\n\n\(paragraph)\n" }.joined(separator: "\n")
    }()

    /// An untracked Markdown file, with an image and links relative to it.
    static let draft = """
      # Draft

      A **new** page, not yet added. It shows the [guide](guide.md) and the project's logo:

      ![Logo](logo.png)

      """

    // MARK: SVG

    /// An SVG the viewer draws as its image, its source a choice away.
    static let markSVG = """
      <svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
        <circle cx="48" cy="48" r="40" fill="#6d5dfc"/>
        <path d="M30 50 l12 12 l24 -28" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round"/>
      </svg>

      """

    // MARK: PNG

    /// A PNG of a colour gradient with a checker, written with stored (uncompressed) blocks.
    static func png(width: Int, height: Int) -> Data {
      var raw = Data()
      for y in 0..<height {
        raw.append(0)
        for x in 0..<width {
          let checker = ((x / 12) + (y / 12)) % 2 == 0
          raw.append(UInt8(x * 255 / max(width - 1, 1)))
          raw.append(UInt8(y * 255 / max(height - 1, 1)))
          raw.append(checker ? 200 : 90)
        }
      }
      var zlib = Data([0x78, 0x01])
      var offset = 0
      while offset < raw.count {
        let length = min(65_535, raw.count - offset)
        let final: UInt8 = offset + length >= raw.count ? 1 : 0
        zlib.append(final)
        zlib.append(contentsOf: [
          UInt8(length & 0xFF), UInt8(length >> 8), UInt8(~length & 0xFF), UInt8((~length >> 8) & 0xFF),
        ])
        zlib.append(raw[offset..<offset + length])
        offset += length
      }
      var a: UInt32 = 1
      var b: UInt32 = 0
      for byte in raw {
        a = (a + UInt32(byte)) % 65_521
        b = (b + a) % 65_521
      }
      let adler = (b << 16) | a
      zlib.append(contentsOf: [
        UInt8(adler >> 24), UInt8((adler >> 16) & 0xFF), UInt8((adler >> 8) & 0xFF), UInt8(adler & 0xFF),
      ])
      var png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
      func chunk(_ type: String, _ body: Data) {
        var length = UInt32(body.count).bigEndian
        png.append(Data(bytes: &length, count: 4))
        let typed = Data(type.utf8) + body
        png.append(typed)
        var crc = crc32(typed).bigEndian
        png.append(Data(bytes: &crc, count: 4))
      }
      var header = Data()
      var w = UInt32(width).bigEndian
      var h = UInt32(height).bigEndian
      header.append(Data(bytes: &w, count: 4))
      header.append(Data(bytes: &h, count: 4))
      header.append(contentsOf: [8, 2, 0, 0, 0])
      chunk("IHDR", header)
      chunk("IDAT", zlib)
      chunk("IEND", Data())
      return png
    }

    private static func crc32(_ data: Data) -> UInt32 {
      var crc: UInt32 = 0xFFFF_FFFF
      for byte in data {
        crc ^= UInt32(byte)
        for _ in 0..<8 { crc = (crc >> 1) ^ (0xEDB8_8320 & (0 &- (crc & 1))) }
      }
      return ~crc
    }
  }

  /// A unified diff of two texts, as `git diff` writes one, for the demo's change replies.
  enum DemoDiff {
    static func lines(_ text: String?) -> [String] {
      guard let text else { return [] }
      var result = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
      if result.last == "" { result.removeLast() }
      return result
    }

    static func count(_ text: String?) -> Int { lines(text).count }

    /// The patch from `old` to `new`; `oldPath` or `newPath` nil for an added or a deleted file.
    static func patch(oldPath: String?, newPath: String?, old: String?, new: String?, context: Int = 3) -> String {
      let a = lines(old)
      let b = lines(new)
      let names = (oldPath ?? newPath ?? "", newPath ?? oldPath ?? "")
      var out = "diff --git a/\(names.0) b/\(names.1)\n"
      if oldPath == nil { out += "new file mode 100644\n" }
      if newPath == nil { out += "deleted file mode 100644\n" }
      if let oldPath, let newPath, oldPath != newPath {
        out += "similarity index 80%\nrename from \(oldPath)\nrename to \(newPath)\n"
      }
      out += "index 1a2b3c4..5d6e7f8" + (oldPath != nil && newPath != nil ? " 100644\n" : "\n")
      if a == b { return oldPath != newPath ? out : "" }
      out += oldPath.map { "--- a/\($0)\n" } ?? "--- /dev/null\n"
      out += newPath.map { "+++ b/\($0)\n" } ?? "+++ /dev/null\n"

      // The longest common subsequence of the two line lists, walked into keep / delete / add steps.
      var table = Array(repeating: Array(repeating: 0, count: b.count + 1), count: a.count + 1)
      for i in stride(from: a.count - 1, through: 0, by: -1) {
        for j in stride(from: b.count - 1, through: 0, by: -1) {
          table[i][j] = a[i] == b[j] ? table[i + 1][j + 1] + 1 : max(table[i + 1][j], table[i][j + 1])
        }
      }
      enum Step { case keep(String), delete(String), add(String) }
      var steps: [Step] = []
      var i = 0
      var j = 0
      while i < a.count || j < b.count {
        if i < a.count, j < b.count, a[i] == b[j] {
          steps.append(.keep(a[i]))
          i += 1
          j += 1
        } else if j < b.count, i == a.count || table[i][j + 1] >= table[i + 1][j] {
          steps.append(.add(b[j]))
          j += 1
        } else {
          steps.append(.delete(a[i]))
          i += 1
        }
      }
      let changed = steps.indices.filter {
        if case .keep = steps[$0] { false } else { true }
      }
      // Hunks: the changed steps with `context` kept lines around them, merged where they touch.
      var ranges: [ClosedRange<Int>] = []
      for index in changed {
        let range = max(0, index - context)...min(steps.count - 1, index + context)
        if let last = ranges.last, range.lowerBound <= last.upperBound + 1 {
          ranges[ranges.count - 1] = last.lowerBound...max(last.upperBound, range.upperBound)
        } else {
          ranges.append(range)
        }
      }
      for range in ranges {
        var before = (old: 0, new: 0)
        for step in steps[..<range.lowerBound] {
          switch step {
          case .keep: before.old += 1; before.new += 1
          case .delete: before.old += 1
          case .add: before.new += 1
          }
        }
        var body = ""
        var counts = (old: 0, new: 0)
        for step in steps[range] {
          switch step {
          case .keep(let line): body += " \(line)\n"; counts.old += 1; counts.new += 1
          case .delete(let line): body += "-\(line)\n"; counts.old += 1
          case .add(let line): body += "+\(line)\n"; counts.new += 1
          }
        }
        let oldStart = counts.old == 0 ? before.old : before.old + 1
        let newStart = counts.new == 0 ? before.new : before.new + 1
        let oldRange = counts.old == 1 ? "\(oldStart)" : "\(oldStart),\(counts.old)"
        let newRange = counts.new == 1 ? "\(newStart)" : "\(newStart),\(counts.new)"
        out += "@@ -\(oldRange) +\(newRange) @@\n" + body
      }
      return out
    }

    /// How many lines the patch adds and removes.
    static func stats(old: String?, new: String?) -> (added: Int, removed: Int) {
      var added = 0
      var removed = 0
      for line in patch(oldPath: "x", newPath: "x", old: old, new: new, context: 0).split(separator: "\n") {
        if line.hasPrefix("+"), !line.hasPrefix("+++") { added += 1 }
        if line.hasPrefix("-"), !line.hasPrefix("---") { removed += 1 }
      }
      return (added, removed)
    }
  }
#endif
