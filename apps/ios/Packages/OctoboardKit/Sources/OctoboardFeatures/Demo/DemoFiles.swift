#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol
  import Synchronization

  /// The demo daemon's answers for the Files panel and the file viewer: `p-octoboard` is a Git repository with three
  /// worktrees, a few branches and commits, an ignored folder, a link, a large file answered in parts, and a
  /// change of every kind. Every reply is delayed a little, so the loading states show.
  enum DemoFiles {
    private typealias F = ProtocolFixtures
    private typealias Fields = F.Fields
    private typealias R = DemoRepo

    /// The replies held for `read_reply_part`, by handle, with the part size their request asked for.
    private static let held = Mutex<[String: (connection: ObjectIdentifier, reply: String, partBytes: Int)]>([:])
    private static let handles = Mutex(0)

    private static var unborn: Bool { UserDefaults.standard.bool(forKey: "demoUnborn") }
    private static var sidebarBranch: String {
      UserDefaults.standard.string(forKey: "demoSidebarBranch") ?? (unborn ? "master" : "feat/sidebar")
    }

    static func answer(
      _ request: ControlInput.BrowseRequest, on connection: ScriptedConnection, projectPath: (String) -> String?
    ) {
      let id = request.id
      let asked = request.partBytes
      func reply(_ fields: Fields) {
        send(id, fields, partBytes: asked, on: connection)
      }
      func root(_ project: String, git: Bool = false) -> String? {
        guard let path = projectPath(project) else {
          deliver(
            F.error(id: id, code: "unknown_project", message: "Unknown project.", params: ["project": project]),
            on: connection, after: 200)
          return nil
        }
        if git && project != R.project {
          deliver(
            F.error(
              id: id, code: "not_a_git_repository", message: "Not a Git repository.", params: ["project": project]),
            on: connection)
          return nil
        }
        return path
      }
      switch request.body {
      case .getProjectSource(let read):
        guard let path = root(read.project) else { return }
        reply(["type": "project_source", "source": source(project: read.project, root: path)])
      case .listProjectDir(let read):
        guard root(read.project, git: read.worktree != nil) != nil else { return }
        reply(listing(read))
      case .searchProjectFiles(let read):
        guard root(read.project) != nil else { return }
        reply(fileSearch(read))
      case .searchProjectContent(let read):
        guard root(read.project) != nil else { return }
        contentSearch(read, id: id, on: connection)
      case .readProjectFile(let read):
        let git = read.worktree != nil || (read.from != nil && read.from != .live)
        guard root(read.project, git: git) != nil else { return }
        if read.project == R.project, DemoFileRanges.answer(request, on: connection) { return }
        readFile(read, id: id, partBytes: asked, on: connection)
      case .listProjectChanges(let read):
        guard root(read.project, git: true) != nil else { return }
        if unborn {
          reply(["type": "project_changes", "project": R.project, "changes": [Fields](), "complete": true])
        } else {
          reply(changes(worktree: read.worktree))
        }
      case .readProjectChange(let read):
        guard root(read.project, git: true) != nil else { return }
        reply(readChange(read))
      case .readProjectChangeBodies(let read):
        guard root(read.project, git: true) != nil else { return }
        reply(changeBodies(read))
      case .listProjectBranches(let read):
        guard root(read.project, git: true) != nil else { return }
        if unborn {
          reply(["type": "project_branches", "project": R.project, "branches": [Fields](), "complete": true])
        } else {
          reply(branches)
        }
      case .compareProjectBranches(let read):
        guard root(read.project, git: true) != nil else { return }
        reply(comparison(read))
      case .readProjectComparisonChange(let read):
        guard root(read.project, git: true) != nil else { return }
        reply(readComparisonChange(read))
      case .readProjectComparisonChangeBodies(let read):
        guard root(read.project, git: true) != nil else { return }
        reply(comparisonBodies(read))
      case .listProjectCommits(let read):
        guard root(read.project, git: true) != nil else { return }
        reply(commits(read))
      case .readProjectCommitChange(let read):
        guard root(read.project, git: true) != nil else { return }
        reply(readCommitChange(read))
      case .readProjectCommitChangeBodies(let read):
        guard root(read.project, git: true) != nil else { return }
        reply(commitBodies(read))
      case .readReplyPart(let read):
        replyPart(read, id: id, on: connection)
      case .readFileRange(let read):
        if case .project(let file) = read.file {
          guard root(file.project, git: file.worktree != nil) != nil else { return }
          if file.project == R.project, DemoFileRanges.answer(request, on: connection) { return }
          fileNotFound(file.path, id: id, on: connection)
          return
        }
        fallthrough
      default:
        connection.deliver(F.error(id: id, code: "unsupported", message: "The demo daemon does not serve this."))
      }
    }

    // MARK: Sending

    /// Delivers `frame` after `delay` milliseconds (150 to 400 by default), as the daemon would take to read it; a
    /// frame the app cannot decode is logged instead of stopping the demo.
    private static func deliver(_ frame: String, on connection: ScriptedConnection, after delay: Int? = nil) {
      let wait = delay ?? Int.random(in: 150...400)
      Task {
        try? await Task.sleep(for: .milliseconds(wait))
        do {
          _ = try JSONDecoder().decode(ControlOutput.Event.self, from: Data(frame.utf8))
          connection.deliver(frame)
        } catch {
          print("DemoFiles: a reply the app cannot read: \(error)\n\(frame.prefix(400))")
        }
      }
    }

    /// Sends `fields` as the reply to request `id`; a reply larger than the request's `partBytes` is held and sent
    /// as its first part.
    private static func send(
      _ id: String?, _ fields: Fields, partBytes: Int?, on connection: ScriptedConnection
    ) {
      var fields = fields
      if let id { fields["id"] = id }
      let frame = F.frame(fields)
      guard let partBytes, frame.utf8.count > partBytes else {
        deliver(frame, on: connection)
        return
      }
      let handle = handles.withLock { count -> String in
        count += 1
        return "held-\(count)"
      }
      held.withLock { $0[handle] = (ObjectIdentifier(connection), frame, partBytes) }
      deliver(
        F.replyPart(id: id, handle: handle, of: frame, offset: 0, partBytes: partBytes), on: connection)
    }

    private static func replyPart(
      _ read: ControlInput.BrowseBody.ReadReplyPart, id: String?, on connection: ScriptedConnection
    ) {
      guard let entry = held.withLock({ $0[read.reply] }), entry.connection == ObjectIdentifier(connection) else {
        deliver(
          F.error(id: id, code: "reply_part_unavailable", message: "The reply is no longer held."), on: connection,
          after: 100)
        return
      }
      deliver(
        F.replyPart(
          id: id, handle: read.reply, of: entry.reply, offset: read.offset, partBytes: read.length ?? entry.partBytes),
        on: connection, after: 350)
    }

    // MARK: Source and listings

    private static func rootID(_ project: String) -> String {
      project == R.project ? "root-1" : "root-\(project)"
    }

    private static func source(project: String, root: String) -> Fields {
      guard project == R.project else {
        return ["project": project, "root": root, "resolved_root": root, "root_id": rootID(project)]
      }
      if unborn {
        return [
          "project": R.project, "root": root, "resolved_root": root, "root_id": rootID(project),
          "git": [
            "repository": "repo-1", "common_dir": "\(root)/.git", "worktree": "wt-main", "scope": "",
            "worktrees": [
              ["id": "wt-main", "root": root, "main": true, "branch": sidebarBranch, "scope_present": true] as Fields
            ],
          ] as Fields,
        ]
      }
      return [
        "project": R.project, "root": root, "resolved_root": root, "root_id": rootID(project),
        "git": [
          "repository": "repo-1", "common_dir": "\(root)/.git", "worktree": "wt-sidebar", "scope": "",
          "worktrees": [
            [
              "id": "wt-main", "root": "/home/dev/octoboard-main", "main": true, "head": R.mainTip, "branch": "main",
              "scope_present": true,
            ] as Fields,
            [
              "id": "wt-sidebar", "root": root, "main": false, "head": R.c3, "branch": sidebarBranch,
              "scope_present": true,
            ] as Fields,
            [
              "id": "wt-sync", "root": "/home/dev/octoboard-state-sync", "main": false, "head": R.otherTip,
              "branch": "feat/state-sync", "scope_present": true,
            ] as Fields,
          ],
        ] as Fields,
      ]
    }

    private static func entry(
      _ name: String, kind: String, size: Int? = nil, target: String? = nil, ignored: Bool = false
    )
      -> Fields
    {
      var fields: Fields = [
        "name": name, "kind": kind, "size": size.map { $0 as any Sendable } ?? NSNull(),
        "version": size == nil ? NSNull() : "v\(size ?? 0)", "target": target.map { $0 as any Sendable } ?? NSNull(),
      ]
      if ignored { fields["ignored"] = true }
      return fields
    }

    private static func listing(_ read: ControlInput.BrowseBody.ListProjectDir) -> Fields {
      let prefix = read.path.isEmpty ? "" : read.path + "/"
      var entries: [Fields] = []
      var folders: Set<String> = []
      for file in R.files(in: read.project) where file.path.hasPrefix(prefix) {
        let rest = file.path.dropFirst(prefix.count)
        if let slash = rest.firstIndex(of: "/") {
          let name = String(rest[..<slash])
          if folders.insert(name).inserted {
            entries.append(
              entry(name, kind: "directory", ignored: read.project == R.project && R.isIgnored(prefix + name)))
          }
        } else {
          entries.append(entry(String(rest), kind: "file", size: file.size, ignored: file.ignored))
        }
      }
      for folder in R.emptyFolders where read.project == R.project && folder.hasPrefix(prefix) {
        let rest = folder.dropFirst(prefix.count)
        let name = String(rest.split(separator: "/").first ?? "")
        if !name.isEmpty, folders.insert(name).inserted { entries.append(entry(name, kind: "directory")) }
      }
      if read.project == R.project, read.path.isEmpty {
        for link in R.links { entries.append(entry(link.path, kind: "symlink", target: link.target)) }
        entries.append(entry(".git", kind: "directory"))
        entries.append(entry(".DS_Store", kind: "file", size: 6148))
      }
      return [
        "type": "project_dir", "project": read.project,
        "worktree": read.worktree.map { $0 as any Sendable } ?? NSNull(),
        "path": read.path, "root_id": rootID(read.project), "entries": entries, "complete": true,
      ]
    }

    private static func fileSearch(_ read: ControlInput.BrowseBody.SearchProjectFiles) -> Fields {
      let query = read.query.trimmingCharacters(in: .whitespaces).lowercased()
      let all = read.includeIgnored == true
      let matching = R.files(in: read.project).filter { file in
        (all || !file.ignored)
          && (query.isEmpty || (file.path.split(separator: "/").last.map { $0.lowercased().contains(query) } ?? false))
      }
      var fields: Fields = [
        "type": "project_file_matches", "project": read.project, "query": read.query, "paths": matching.map(\.path),
        "complete": true,
      ]
      let ignored = matching.filter(\.ignored).map(\.path)
      if !ignored.isEmpty { fields["ignored"] = ignored }
      return fields
    }

    // MARK: Content search

    private static func contentSearch(
      _ read: ControlInput.BrowseBody.SearchProjectContent, id: String?, on connection: ScriptedConnection
    ) {
      deliver(F.ack(id: id), on: connection, after: 150)
      let pattern: String
      if read.regex == true {
        pattern = read.query
      } else {
        let escaped = NSRegularExpression.escapedPattern(for: read.query)
        pattern = read.wholeWord == true ? "\\b\(escaped)\\b" : escaped
      }
      guard
        let expression = try? NSRegularExpression(
          pattern: pattern, options: read.matchCase == true ? [] : [.caseInsensitive])
      else {
        deliver(
          F.frame([
            "type": "project_content_search_ended", "search": read.search, "project": read.project, "matches": 0,
            "files": 0, "complete": true,
          ]),
          on: connection, after: 300)
        return
      }
      let masks = (read.fileMask ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty }
      let included = masks.filter { !$0.hasPrefix("!") }
      let excluded = masks.filter { $0.hasPrefix("!") }.map { String($0.dropFirst()) }
      func allowed(_ path: String) -> Bool {
        let name = String(path.split(separator: "/").last ?? "")
        func hit(_ glob: String) -> Bool { fnmatch(glob, glob.contains("/") ? path : name, 0) == 0 }
        if let directory = read.directory, !(path.hasPrefix(directory + "/")) { return false }
        if !included.isEmpty, !included.contains(where: hit) { return false }
        return !excluded.contains(where: hit)
      }
      var batches: [[Fields]] = [[]]
      var matchCount = 0
      var fileCount = 0
      for file in R.files(in: read.project) where allowed(file.path) && (read.includeIgnored == true || !file.ignored) {
        guard let text = file.text else { continue }
        var found = false
        for (offset, line) in DemoDiff.lines(text).enumerated() {
          let whole = NSRange(line.startIndex..., in: line)
          let hits = expression.matches(in: line, range: whole).filter { $0.range.length > 0 }
          guard !hits.isEmpty else { continue }
          found = true
          matchCount += hits.count
          // The line is clipped to about 250 characters, starting 40 before its first match.
          let first = hits[0].range.location
          let start = first > 40 && line.utf16.count > 250 ? first - 40 : 0
          let units = Array(line.utf16)
          let end = min(units.count, start + 250)
          let shown = String(decoding: units[start..<end], as: UTF16.self)
          let batch: Fields = [
            "path": file.path, "line": offset + 1, "text": shown, "text_start": start,
            "ranges": hits.map { ["start": $0.range.location, "end": $0.range.location + $0.range.length] as Fields },
            "clipped_end": end < units.count,
          ]
          if batches[batches.count - 1].count >= 12 { batches.append([]) }
          batches[batches.count - 1].append(batch)
        }
        if found { fileCount += 1 }
      }
      for (index, batch) in batches.enumerated() where !batch.isEmpty {
        deliver(
          F.frame(["type": "project_content_matches", "search": read.search, "project": read.project, "matches": batch]
          ),
          on: connection, after: 300 + index * 250)
      }
      deliver(
        F.frame([
          "type": "project_content_search_ended", "search": read.search, "project": read.project,
          "matches": matchCount, "files": fileCount, "complete": true,
        ]),
        on: connection, after: 350 + batches.count * 250)
    }

    // MARK: Files

    private static func readFile(
      _ read: ControlInput.BrowseBody.ReadProjectFile, id: String?, partBytes: Int?, on connection: ScriptedConnection
    ) {
      let file = R.files(in: read.project).first { $0.path == read.path }
      guard let text = text(of: read, file: file) else {
        fileNotFound(read.path, id: id, on: connection)
        return
      }
      let source: Fields
      switch read.from {
      case .index?: source = ["kind": "index", "worktree": read.worktree ?? "wt-sidebar", "blob": blob(read.path)]
      case .commit(let commit)?: source = ["kind": "commit", "commit": commit.commit, "blob": blob(read.path)]
      default: source = live(read.path, project: read.project)
      }
      var fields: Fields = [
        "type": "project_file", "project": read.project,
        "worktree": read.worktree.map { $0 as any Sendable } ?? NSNull(),
        "path": read.path, "source": source,
      ]
      if let data = file?.data {
        fields["file"] =
          [
            "size": data.count, "kind": "binary", "media_type": "image/png", "data": data.base64EncodedString(),
          ] as Fields
      } else {
        fields["file"] = fileContent(text)
      }
      send(id, fields, partBytes: partBytes, on: connection)
    }

    private static func fileNotFound(_ path: String, id: String?, on connection: ScriptedConnection) {
      deliver(
        F.error(id: id, code: "file_not_found", message: "The file does not exist any more.", params: ["path": path]),
        on: connection)
    }

    /// The text a read finds at its path: the file on disk, the index or a commit's version.
    private static func text(of read: ControlInput.BrowseBody.ReadProjectFile, file: R.File?) -> String? {
      if file?.data != nil { return "" }
      switch (read.from, read.path) {
      case (.commit(let commit)?, "Sources/Sidebar/SidebarView.swift"):
        return versionOfSidebar(commit.commit)
      case (.index?, "Sources/Sidebar/SidebarView.swift"): return R.sidebar[4]
      case (.index?, "Sources/Sidebar/SessionRow.swift"): return R.sessionRow[1]
      default: return file?.text
      }
    }

    private static func versionOfSidebar(_ commit: String) -> String {
      switch commit {
      case R.c1: R.sidebar[1]
      case R.c2: R.sidebar[2]
      case R.c3: R.sidebar[3]
      default: R.sidebar[0]
      }
    }

    private static func fileContent(_ text: String) -> Fields {
      ["size": text.utf8.count, "kind": "text", "media_type": NSNull(), "text": text]
    }

    private static func live(_ path: String, project: String = R.project) -> Fields {
      ["kind": "live", "root_id": rootID(project), "version": "v\(abs(path.hashValue % 100_000))"]
    }

    private static func blob(_ path: String) -> String {
      var value = UInt64(truncatingIfNeeded: abs(path.hashValue))
      var out = ""
      while out.count < 40 {
        out += String(value, radix: 16)
        value = value &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
      }
      return String(out.prefix(40))
    }

    // MARK: Changes

    /// What a change is between: the old and the new text of the file, absent where it is added or deleted.
    private struct Versions {
      var old: String?
      var new: String?
      var oldPath: String?
      var newPath: String?
      var binary: Data?
    }

    private static func side(
      _ path: String?, kind: String = "file", source: Fields, text: String?, binary: Data? = nil, body: Bool = false
    ) -> Fields {
      guard let path else { return ["state": "absent"] }
      var fields: Fields = ["state": "present", "path": path, "kind": kind, "source": source]
      if body, let binary {
        fields["file"] =
          ["size": binary.count, "kind": "binary", "media_type": "image/png", "data": binary.base64EncodedString()]
          as Fields
      } else if body, let text {
        fields["file"] = fileContent(text)
      }
      if let text { fields["lines"] = DemoDiff.count(text) }
      return fields
    }

    private static func listed(_ path: String?, source: Fields) -> Fields {
      guard let path else { return ["state": "absent"] }
      return ["state": "present", "path": path, "kind": "file", "source": source]
    }

    private static func commitSource(_ commit: String, _ path: String) -> Fields {
      ["kind": "commit", "commit": commit, "blob": blob(commit + path)]
    }

    private static func indexSource(_ path: String, worktree: String = "wt-sidebar") -> Fields {
      ["kind": "index", "worktree": worktree, "blob": blob("index" + path)]
    }

    private static func stats(_ versions: Versions) -> Fields? {
      guard versions.binary == nil, versions.old != nil || versions.new != nil else { return nil }
      let counts = DemoDiff.stats(old: versions.old, new: versions.new)
      return ["added": counts.added, "removed": counts.removed]
    }

    /// A listed change of `group` with its stats.
    private static func entry(
      _ group: String, _ versions: Versions, old oldSource: Fields, new newSource: Fields
    ) -> Fields {
      var fields: Fields = [
        "group": group, "old": listed(versions.oldPath, source: oldSource),
        "new": listed(versions.newPath, source: newSource),
      ]
      if let stats = stats(versions) { fields["stats"] = stats }
      return fields
    }

    private static let sidebarPath = "Sources/Sidebar/SidebarView.swift"
    private static let rowPath = "Sources/Sidebar/SessionRow.swift"

    private static func changes(worktree: String?) -> Fields {
      var list: [Fields] = []
      if worktree == "wt-main" || worktree == "wt-sync" {
        let readme = Versions(old: R.readmeNow, new: R.readmeWorktree, oldPath: "README.md", newPath: "README.md")
        list.append(
          entry("unstaged", readme, old: indexSource("README.md", worktree: worktree ?? ""), new: live("README.md")))
      } else {
        if StoreDemo.report == nil {
          list.append(["group": "conflicted", "path": "docs/merge.md", "conflict": "both_modified"])
        }
        list.append(
          entry(
            "staged",
            Versions(old: R.sidebar[3], new: R.sidebar[4], oldPath: sidebarPath, newPath: sidebarPath),
            old: commitSource(R.c3, sidebarPath), new: indexSource(sidebarPath)))
        list.append(
          entry(
            "staged",
            Versions(old: R.rowOld, new: R.sessionRow[1], oldPath: "Sources/Sidebar/Row.swift", newPath: rowPath),
            old: commitSource(R.c3, "Sources/Sidebar/Row.swift"), new: indexSource(rowPath)))
        list.append(
          entry(
            "staged",
            Versions(old: nil, new: "", oldPath: nil, newPath: "docs/logo.png", binary: R.png(width: 96, height: 96)),
            old: commitSource(R.c3, "none"), new: indexSource("docs/logo.png")))
        list.append(
          entry(
            "unstaged",
            Versions(old: R.sidebar[4], new: R.sidebar[5], oldPath: sidebarPath, newPath: sidebarPath),
            old: indexSource(sidebarPath), new: live(sidebarPath)))
        list.append(
          entry(
            "unstaged", Versions(old: R.notes, new: nil, oldPath: "docs/notes.txt", newPath: nil),
            old: indexSource("docs/notes.txt"), new: live("docs/notes.txt")))
        list.append(
          entry(
            "untracked",
            Versions(old: nil, new: "- a todo\n- another\n", oldPath: nil, newPath: "scratch/todo.txt"),
            old: indexSource("none"), new: live("scratch/todo.txt")))
        // An untracked SVG and Markdown file, each shown whole with its rendered-or-source choice.
        for (path, text) in [("docs/mark.svg", R.markSVG), ("docs/draft.md", R.draft)] {
          list.append(
            entry(
              "untracked", Versions(old: nil, new: text, oldPath: nil, newPath: path),
              old: indexSource("none"), new: live(path)))
        }
      }
      if StoreDemo.report != nil && UserDefaults.standard.bool(forKey: "demoCompactChanges") {
        list.removeAll { $0["group"] as? String == "untracked" }
      }
      return [
        "type": "project_changes", "project": R.project, "worktree": worktree.map { $0 as any Sendable } ?? NSNull(),
        "head": worktree == "wt-main" ? R.mainTip : worktree == "wt-sync" ? R.otherTip : R.c3, "changes": list,
        "complete": true,
      ]
    }

    /// The two versions an uncommitted change of `group` at `path` is between.
    private static func uncommittedVersions(
      group: ControlInput.ChangeGroup, path: String, oldPath: String?
    ) -> Versions {
      switch (group, path) {
      case (.staged, sidebarPath):
        Versions(old: R.sidebar[3], new: R.sidebar[4], oldPath: sidebarPath, newPath: sidebarPath)
      case (.staged, rowPath):
        Versions(old: R.rowOld, new: R.sessionRow[1], oldPath: "Sources/Sidebar/Row.swift", newPath: rowPath)
      case (.staged, "docs/logo.png"):
        Versions(old: nil, new: "", oldPath: nil, newPath: path, binary: R.png(width: 96, height: 96))
      case (.unstaged, sidebarPath):
        Versions(old: R.sidebar[4], new: R.sidebar[5], oldPath: sidebarPath, newPath: sidebarPath)
      case (.unstaged, "README.md"):
        Versions(old: R.readmeNow, new: R.readmeWorktree, oldPath: path, newPath: path)
      case (.unstaged, _) where oldPath == "docs/notes.txt":
        Versions(old: R.notes, new: nil, oldPath: "docs/notes.txt", newPath: nil)
      case (.untracked, "docs/mark.svg"):
        Versions(old: nil, new: R.markSVG, oldPath: nil, newPath: path)
      case (.untracked, "docs/draft.md"):
        Versions(old: nil, new: R.draft, oldPath: nil, newPath: path)
      default:
        Versions(old: nil, new: "- a todo\n- another\n", oldPath: nil, newPath: path)
      }
    }

    private static func path(of ref: ControlInput.SideRef) -> String? {
      if case .present(let present) = ref { present.path } else { nil }
    }

    private static func changeBody(
      _ type: String, versions: Versions, old: Fields, new: Fields, extra: Fields, withPatch: Bool = true
    ) -> Fields {
      let name = versions.newPath ?? versions.oldPath ?? ""
      var fields = extra
      fields["type"] = type
      fields["old"] = side(versions.oldPath, source: old, text: versions.old)
      fields["new"] = side(
        versions.newPath, source: new, text: versions.new, binary: versions.binary, body: versions.binary != nil)
      if withPatch {
        let patch =
          versions.binary != nil
          ? "diff --git a/\(name) b/\(name)\nnew file mode 100644\nBinary files /dev/null and b/\(name) differ\n"
          : DemoDiff.patch(
            oldPath: versions.oldPath, newPath: versions.newPath, old: versions.old, new: versions.new)
        fields["patch"] = fileContent(patch)
      }
      return fields
    }

    private static func readChange(_ read: ControlInput.BrowseBody.ReadProjectChange) -> Fields {
      let newPath = path(of: read.change.new) ?? path(of: read.change.old) ?? ""
      let versions = uncommittedVersions(
        group: read.change.group, path: newPath, oldPath: path(of: read.change.old))
      let staged = read.change.group == .staged
      let worktree = read.worktree ?? "wt-sidebar"
      var fields = changeBody(
        "project_change", versions: versions,
        old: staged
          ? commitSource(R.c3, versions.oldPath ?? "") : indexSource(versions.oldPath ?? "", worktree: worktree),
        new: staged ? indexSource(versions.newPath ?? "", worktree: worktree) : live(versions.newPath ?? ""),
        extra: [
          "project": R.project, "worktree": read.worktree.map { $0 as any Sendable } ?? NSNull(),
          "group": read.change.group.rawValue, "head": R.c3,
        ],
        withPatch: read.change.group != .untracked)
      if read.change.group == .untracked, let text = versions.new {
        fields["new"] = side(versions.newPath, source: live(newPath), text: text, body: true)
      }
      return fields
    }

    private static func changeBodies(_ read: ControlInput.BrowseBody.ReadProjectChangeBodies) -> Fields {
      let newPath = path(of: read.change.new) ?? path(of: read.change.old) ?? ""
      let versions = uncommittedVersions(
        group: read.change.group, path: newPath, oldPath: path(of: read.change.old))
      return [
        "type": "project_change_bodies", "project": R.project,
        "worktree": read.worktree.map { $0 as any Sendable } ?? NSNull(), "group": read.change.group.rawValue,
        "old": side(versions.oldPath, source: sourceFields(read.old), text: versions.old, body: true),
        "new": side(versions.newPath, source: sourceFields(read.new), text: versions.new, body: true),
      ]
    }

    /// A version a bodies request names, as the source it came from.
    private static func sourceFields(_ version: ControlInput.SideVersion) -> Fields {
      guard case .present(let present) = version else { return live("x") }
      switch present.source {
      case .live(let live): return ["kind": "live", "root_id": live.rootId, "version": live.version]
      case .index(let index): return ["kind": "index", "worktree": index.worktree, "blob": index.blob]
      case .commit(let commit): return ["kind": "commit", "commit": commit.commit, "blob": commit.blob]
      default: return live("x")
      }
    }

    // MARK: Branches, comparisons and commits

    private static var branches: Fields {
      [
        "type": "project_branches", "project": R.project,
        "branches": [
          [
            "name": "feat/files", "commit": R.otherTip,
          ] as Fields,
          [
            "name": sidebarBranch, "commit": R.c3,
            "origin": [
              "responsible_session": "s-sidebar", "responsible_title": "Sidebar rework",
              "responsible_since": 1_763_590_000_000,
            ] as Fields,
          ] as Fields,
          [
            "name": "feat/state-sync", "commit": R.otherTip,
            "origin": [
              "responsible_session": "s-sync", "responsible_title": "Implement state sync",
              "responsible_since": 1_763_592_000_000,
            ] as Fields,
          ] as Fields,
          [
            "name": "fix/typos", "commit": R.baseCommit,
          ] as Fields,
          [
            "name": "main", "commit": R.mainTip, "upstream": ["name": "origin/main", "commit": R.originMain] as Fields,
          ] as Fields,
        ], "complete": true,
      ]
    }

    private static func endpoint(branch: String, commit: String, remote: Bool = false) -> Fields {
      var fields: Fields = ["branch": branch, "commit": commit]
      if remote { fields["remote"] = true }
      return fields
    }

    private static func commit(of branch: String) -> String {
      switch branch {
      case sidebarBranch: R.c3
      case "main": R.mainTip
      case "fix/typos": R.baseCommit
      default: R.otherTip
      }
    }

    private static func comparison(_ read: ControlInput.BrowseBody.CompareProjectBranches) -> Fields {
      let remote = read.leftRemote == true
      let left = endpoint(branch: read.left, commit: remote ? R.originMain : commit(of: read.left), remote: remote)
      let right = endpoint(branch: read.right, commit: commit(of: read.right))
      var list: [Fields] = []
      var base = R.baseCommit
      switch read.right {
      case sidebarBranch:
        list = comparedChanges(tip: R.c3, base: R.baseCommit)
      case "main":
        base = R.originMain
        let readme = Versions(old: R.readmeOrigin, new: R.readmeNow, oldPath: "README.md", newPath: "README.md")
        list = [
          entry(
            "committed", readme, old: commitSource(R.originMain, "README.md"), new: commitSource(R.mainTip, "README.md")
          )
        ]
      default:
        let guide = Versions(old: R.guide[0], new: R.guide[1], oldPath: "docs/guide.md", newPath: "docs/guide.md")
        list = [
          entry(
            "committed", guide, old: commitSource(R.baseCommit, "docs/guide.md"),
            new: commitSource(R.otherTip, "docs/guide.md"))
        ]
      }
      return [
        "type": "project_comparison", "project": R.project, "left": left, "right": right, "base": base,
        "changes": list, "complete": true,
      ]
    }

    private static func comparedChanges(tip: String, base: String) -> [Fields] {
      [
        entry(
          "committed",
          Versions(old: R.sidebar[0], new: R.sidebar[3], oldPath: sidebarPath, newPath: sidebarPath),
          old: commitSource(base, sidebarPath), new: commitSource(tip, sidebarPath)),
        entry(
          "committed", Versions(old: nil, new: R.sessionRow[0], oldPath: nil, newPath: rowPath),
          old: commitSource(base, "none"), new: commitSource(tip, rowPath)),
        entry(
          "committed",
          Versions(old: R.guide[0], new: R.guide[1], oldPath: "docs/guide.md", newPath: "docs/guide.md"),
          old: commitSource(base, "docs/guide.md"), new: commitSource(tip, "docs/guide.md")),
        entry(
          "committed",
          Versions(old: nil, new: R.sidebarTests, oldPath: nil, newPath: "Tests/SidebarTests.swift"),
          old: commitSource(base, "none"), new: commitSource(tip, "Tests/SidebarTests.swift")),
      ]
    }

    /// The versions a committed change at `path` is between, for the comparison with `base` and `tip` or one commit.
    private static func committedVersions(path: String, commit: String?) -> Versions {
      switch (commit, path) {
      case (.some(R.c1), sidebarPath):
        return Versions(old: R.sidebar[0], new: R.sidebar[1], oldPath: path, newPath: path)
      case (.some(R.c2), sidebarPath):
        return Versions(old: R.sidebar[1], new: R.sidebar[2], oldPath: path, newPath: path)
      case (.some(R.c3), sidebarPath):
        return Versions(old: R.sidebar[2], new: R.sidebar[3], oldPath: path, newPath: path)
      case (nil, sidebarPath):
        return Versions(old: R.sidebar[0], new: R.sidebar[3], oldPath: path, newPath: path)
      case (_, rowPath):
        return Versions(old: nil, new: R.sessionRow[0], oldPath: nil, newPath: path)
      case (_, "Tests/SidebarTests.swift"):
        return Versions(old: nil, new: R.sidebarTests, oldPath: nil, newPath: path)
      case (_, "README.md"):
        return Versions(old: R.readmeOrigin, new: R.readmeNow, oldPath: path, newPath: path)
      default:
        return Versions(old: R.guide[0], new: R.guide[1], oldPath: path, newPath: path)
      }
    }

    private static func ends(_ endpoint: ControlInput.ComparisonEndpoint) -> Fields {
      var fields: Fields = ["branch": endpoint.branch, "commit": endpoint.commit]
      if endpoint.remote == true { fields["remote"] = true }
      if endpoint.empty == true { fields["empty"] = true }
      return fields
    }

    private static func readComparisonChange(_ read: ControlInput.BrowseBody.ReadProjectComparisonChange) -> Fields {
      let path = path(of: read.change.new) ?? path(of: read.change.old) ?? ""
      let versions = committedVersions(path: path, commit: read.right.branch == sidebarBranch ? nil : "other")
      return changeBody(
        "project_comparison_change", versions: versions, old: commitSource(read.base, versions.oldPath ?? ""),
        new: commitSource(read.right.commit, versions.newPath ?? ""),
        extra: [
          "project": R.project, "left": ends(read.left), "right": ends(read.right), "base": read.base,
        ])
    }

    private static func comparisonBodies(_ read: ControlInput.BrowseBody.ReadProjectComparisonChangeBodies) -> Fields {
      let path = path(of: read.change.new) ?? path(of: read.change.old) ?? ""
      let versions = committedVersions(path: path, commit: read.right.branch == sidebarBranch ? nil : "other")
      return [
        "type": "project_comparison_change_bodies", "project": R.project, "left": ends(read.left),
        "right": ends(read.right), "base": read.base,
        "old": side(versions.oldPath, source: sourceFields(read.old), text: versions.old, body: true),
        "new": side(versions.newPath, source: sourceFields(read.new), text: versions.new, body: true),
      ]
    }

    private static func commits(_ read: ControlInput.BrowseBody.ListProjectCommits) -> Fields {
      var list: [Fields] = []
      func commit(_ id: String, parent: String, subject: String, _ changes: [Fields]) -> Fields {
        ["commit": id, "parent": parent, "subject": subject, "changes": changes]
      }
      func change(_ path: String, _ id: String, parent: String) -> Fields {
        let versions = committedVersions(path: path, commit: id)
        return entry("committed", versions, old: commitSource(parent, path), new: commitSource(id, path))
      }
      if read.tip == R.c3 {
        list = [
          commit(
            R.c3, parent: R.c2, subject: "Count the sessions that are not archived",
            [change(sidebarPath, R.c3, parent: R.c2)]),
          commit(
            R.c2, parent: R.c1, subject: "Add the session row",
            [
              change(sidebarPath, R.c2, parent: R.c1), change(rowPath, R.c2, parent: R.c1),
              change("Tests/SidebarTests.swift", R.c2, parent: R.c1),
            ]),
          commit(
            R.c1, parent: R.baseCommit, subject: "Start the sidebar",
            [change(sidebarPath, R.c1, parent: R.baseCommit), change("docs/guide.md", R.c1, parent: R.baseCommit)]),
        ]
      } else if read.tip == R.mainTip {
        list = [
          commit(
            R.mainTip, parent: R.originMain, subject: "Update the readme",
            [change("README.md", R.mainTip, parent: R.originMain)])
        ]
      }
      return [
        "type": "project_commits", "project": R.project, "base": read.base, "tip": read.tip, "commits": list,
        "complete": true, "commits_complete": true,
      ]
    }

    private static func readCommitChange(_ read: ControlInput.BrowseBody.ReadProjectCommitChange) -> Fields {
      let path = path(of: read.change.new) ?? path(of: read.change.old) ?? ""
      let versions = committedVersions(path: path, commit: read.commit)
      return changeBody(
        "project_commit_change", versions: versions,
        old: commitSource(read.parent.value ?? R.baseCommit, versions.oldPath ?? ""),
        new: commitSource(read.commit, versions.newPath ?? ""),
        extra: [
          "project": R.project, "commit": read.commit,
          "parent": read.parent.value.map { $0 as any Sendable } ?? NSNull(),
        ])
    }

    private static func commitBodies(_ read: ControlInput.BrowseBody.ReadProjectCommitChangeBodies) -> Fields {
      let path = path(of: read.change.new) ?? path(of: read.change.old) ?? ""
      let versions = committedVersions(path: path, commit: read.commit)
      return [
        "type": "project_commit_change_bodies", "project": R.project, "commit": read.commit,
        "parent": read.parent.value.map { $0 as any Sendable } ?? NSNull(),
        "old": side(versions.oldPath, source: sourceFields(read.old), text: versions.old, body: true),
        "new": side(versions.newPath, source: sourceFields(read.new), text: versions.new, body: true),
      ]
    }
  }
#endif
