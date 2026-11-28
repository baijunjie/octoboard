import Foundation
import OctoboardProtocol

@testable import OctoboardClient

/// Wire records of the browse replies, as the daemon writes them, decoded.
enum FilesFixture {
  typealias Fields = ProtocolFixtures.Fields

  static func entry(
    _ name: String, kind: String = "file", target: String? = nil, ignored: Bool = false, size: Int? = nil
  ) throws -> ControlOutput.BrowseEntry {
    var fields: Fields = [
      "name": name, "kind": kind, "size": size.map { $0 as any Sendable } ?? NSNull(), "version": NSNull(),
      "target": target.map { $0 as any Sendable } ?? NSNull(),
    ]
    if ignored { fields["ignored"] = true }
    return try decoded(fields)
  }

  static func live(_ version: String = "v1") -> Fields { ["kind": "live", "root_id": "root", "version": version] }
  static func index(_ blob: String = "b1") -> Fields { ["kind": "index", "worktree": "wt-main", "blob": blob] }
  static func commit(_ id: String = "c1", blob: String = "b1") -> Fields {
    ["kind": "commit", "commit": id, "blob": blob]
  }

  static func present(_ path: String, kind: String = "file", source: Fields? = nil) -> Fields {
    ["state": "present", "path": path, "kind": kind, "source": source ?? live()]
  }

  static let absent: Fields = ["state": "absent"]

  static func outOfScope(_ path: String) -> Fields { ["state": "out_of_scope", "repository_path": path] }

  static func change(
    _ group: String, old: Fields, new: Fields, added: Int? = nil, removed: Int? = nil
  ) throws -> ControlOutput.ChangeEntry {
    var fields: Fields = ["group": group, "old": old, "new": new]
    if let added, let removed { fields["stats"] = ["added": added, "removed": removed] as Fields }
    return try decoded(fields)
  }

  static func conflicted(_ path: String, _ conflict: String = "both_modified") throws -> ControlOutput.ChangeEntry {
    try decoded(["group": "conflicted", "path": path, "conflict": conflict])
  }

  static func modified(_ group: String, _ path: String, source: Fields? = nil) throws -> ControlOutput.ChangeEntry {
    try change(group, old: present(path, source: source), new: present(path, source: source))
  }

  static func item(_ entry: ControlOutput.ChangeEntry) -> ChangeItem { ChangeItems.item(entry) }

  static func worktreeFields(_ id: String, main: Bool = false, branch: String?, head: String? = "h1") -> Fields {
    [
      "id": id, "root": "/r/\(id)", "main": main, "head": head.map { $0 as any Sendable } ?? NSNull(),
      "branch": branch.map { $0 as any Sendable } ?? NSNull(), "scope_present": true,
    ]
  }

  static func worktree(_ id: String, main: Bool = false, branch: String?, head: String? = "h1") throws
    -> ControlOutput.WorktreeInfo
  {
    try decoded(worktreeFields(id, main: main, branch: branch, head: head))
  }

  static func git(own: String, _ worktrees: [Fields]) throws -> ControlOutput.GitSourceInfo {
    try decoded([
      "repository": "repo", "common_dir": "/r/.git", "worktree": own, "scope": "", "worktrees": worktrees,
    ])
  }

  static func branch(_ name: String, commit: String = "c0", upstream: (String, String)? = nil) throws
    -> ControlOutput.BranchInfo
  {
    var fields: Fields = ["name": name, "commit": commit]
    if let upstream { fields["upstream"] = ["name": upstream.0, "commit": upstream.1] as Fields }
    return try decoded(fields)
  }

  static func textFile(_ text: String) -> Fields {
    ["size": text.utf8.count, "kind": "text", "media_type": NSNull(), "text": text]
  }

  static func binaryFile(size: Int = 4, mediaType: String? = nil, data: String = "AAAA") -> Fields {
    ["size": size, "kind": "binary", "media_type": mediaType.map { $0 as any Sendable } ?? NSNull(), "data": data]
  }

  static func fileContent(_ text: String) throws -> ControlOutput.FileContent { try decoded(textFile(text)) }

  static func binary(size: Int = 4, mediaType: String? = nil, data: String = "AAAA") throws -> ControlOutput.FileContent
  {
    try decoded(binaryFile(size: size, mediaType: mediaType, data: data))
  }

  static func sideRead(_ fields: Fields) throws -> ControlOutput.SideRead { try decoded(fields) }

  static func read(
    _ path: String, kind: String = "file", file: Fields? = nil, lines: Int? = nil
  ) throws -> ControlOutput.SideRead {
    var fields = present(path, kind: kind)
    if let file { fields["file"] = file }
    if let lines { fields["lines"] = lines }
    return try sideRead(fields)
  }

  static func matchEntry(
    path: String = "a.swift", line: Int = 1, text: String, textStart: Int = 0, ranges: [(Int, Int)],
    clippedEnd: Bool = false
  ) throws -> ControlOutput.ContentMatch {
    try decoded([
      "path": path, "line": line, "text": text, "text_start": textStart,
      "ranges": ranges.map { ["start": $0.0, "end": $0.1] as Fields }, "clipped_end": clippedEnd,
    ])
  }
}
