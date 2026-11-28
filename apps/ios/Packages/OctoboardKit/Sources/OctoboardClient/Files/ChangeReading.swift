import Foundation
import OctoboardProtocol

/// Where a change is read from: a worktree's uncommitted changes, a comparison of two branches at the commits it
/// resolved, or one commit and its parent.
public enum ChangeOrigin: Equatable, Sendable {
  /// `worktree` is its id; nil for the one holding the project's directory.
  case worktree(String?)
  case comparison(left: ControlOutput.ComparisonEndpoint, right: ControlOutput.ComparisonEndpoint, base: String)
  case commit(CommitRef)

  /// Tells one origin from another for a change shown: another worktree or another pair of commits is another subject.
  public var identity: String {
    switch self {
    case .worktree(let id): "worktree:\(id ?? "")"
    case .comparison(_, let right, let base): "comparison:\(base):\(right.commit)"
    case .commit(let commit): "commit:\(commit.parent ?? ""):\(commit.commit)"
    }
  }

  /// The worktree a live or index read is made in.
  var worktree: String? {
    if case .worktree(let id) = self { id } else { nil }
  }
}

/// A file body as the viewer shows it: text, an image the daemon recognised, or anything else.
public enum FileBody: Equatable, Sendable {
  case text(String, size: Int)
  case image(mediaType: String, data: Data, size: Int)
  case binary(size: Int)

  public init(_ content: ControlOutput.FileContent) {
    switch content.kind {
    case .text:
      self = .text(content.text ?? "", size: content.size)
    default:
      let data = Data(base64Encoded: content.data ?? "") ?? Data()
      if let type = content.mediaType, type.hasPrefix("image/"), !data.isEmpty {
        self = .image(mediaType: type, data: data, size: content.size)
      } else {
        self = .binary(size: content.size)
      }
    }
  }

  public var size: Int {
    switch self {
    case .text(_, let size), .image(_, _, let size), .binary(let size): size
    }
  }

  var isText: Bool {
    if case .text = self { true } else { false }
  }

  var isImage: Bool {
    if case .image = self { true } else { false }
  }
}

extension ChangePresentation {
  /// Whether the change has no lines to draw, so its file is shown whole instead.
  public var showsWholeFile: Bool {
    switch self {
    case .identical, .renamedUnchanged: true
    default: false
    }
  }
}

/// Which presentation a change gets ("What it shows" in `docs/product/project-pane-git-change-viewer.md`).
public enum ChangePresentation: Equatable, Sendable {
  /// One side lies outside the project: only the permitted side is shown, with the restriction named.
  case restricted(hidden: Side, repositoryPath: String, shown: FileBody?)
  /// One side alone, with no patch (an untracked file): new content shown whole as a file, whatever its kind but a raster
  /// image, which is an `image` change.
  case single(FileBody)
  /// One side alone that is no file: a symbolic link or a repository of its own.
  case notFile(ControlOutput.SideKind)
  /// A line diff drawn from the patch.
  case text(patch: String)
  /// The two sides hold the same content now; the file is read whole to show it (`ChangeViewerModel.whole`).
  case identical
  /// A rename that changed nothing else; the file is read whole to show it (`ChangeViewerModel.whole`).
  case renamedUnchanged
  /// The two images, or the one that exists.
  case image(old: FileBody?, new: FileBody?)
  /// A binary side, or an image facing text: no line diff.
  case binary(old: Int?, new: Int?)
  /// No patch to draw a diff from.
  case unreadable

  public enum Side: Equatable, Sendable {
    case old
    case new
  }
}

/// A missing newline at the end of a version, which the viewer words in a notice rather than as a line.
public enum NoNewlineNote: Equatable, Sendable {
  case old
  case new
  case both
}

/// A change read: both sides as the daemon read them, its patch, and what to show of it.
public struct LoadedChange: Equatable, Sendable {
  public var old: ControlOutput.SideRead
  public var new: ControlOutput.SideRead
  public var patch: String?
  public var presentation: ChangePresentation
  /// Whether a diff's patch is past what is drawn as a diff (1,000,000 characters or 10,000 lines).
  public var isLarge: Bool
  public var noNewline: NoNewlineNote?

  public init(
    item: ChangeItem, old: ControlOutput.SideRead, new: ControlOutput.SideRead, patch: ControlOutput.FileContent?
  ) {
    self.old = old
    self.new = new
    let text = patch.map(Self.text)
    self.patch = text
    presentation = Self.presentation(item: item, old: old, new: new, patch: text)
    if let text, case .text = presentation {
      isLarge = text.utf16.count > 1_000_000 || text.reduce(0) { $1 == "\n" ? $0 + 1 : $0 } > 10_000
      noNewline = Self.noNewline(in: text)
    } else {
      isLarge = false
      noNewline = nil
    }
  }

  /// A patch or a body as text; one that is not valid UTF-8 is read with replacement characters.
  static func text(_ content: ControlOutput.FileContent) -> String {
    if content.kind == .text { return content.text ?? "" }
    return String(decoding: Data(base64Encoded: content.data ?? "") ?? Data(), as: UTF8.self)
  }

  private static func body(_ side: ControlOutput.SideRead) -> FileBody? {
    if case .present(let present) = side, let file = present.file { FileBody(file) } else { nil }
  }

  static func presentation(
    item: ChangeItem, old: ControlOutput.SideRead, new: ControlOutput.SideRead, patch: String?
  ) -> ChangePresentation {
    let listed = item.sides
    if case .outOfScope = old {
      var path = ""
      if case .outOfScope(let side) = listed?.old { path = side.repositoryPath }
      return .restricted(hidden: .old, repositoryPath: path, shown: body(new))
    }
    if case .outOfScope = new {
      var path = ""
      if case .outOfScope(let side) = listed?.new { path = side.repositoryPath }
      return .restricted(hidden: .new, repositoryPath: path, shown: body(old))
    }
    // One side alone with no patch is an untracked file, shown whole as a file read for itself is (an SVG with its
    // image-or-source choice, a binary file as the stand-in); a raster image is the exception, shown as an image change
    // with its absent side said.
    if patch == nil, let alone = alone(old, new), case .present(let side) = alone, let file = side.file,
      !FileBody(file).isImage
    {
      return .single(FileBody(file))
    }
    let bodies = [body(old), body(new)].compactMap { $0 }
    if !bodies.isEmpty, bodies.allSatisfy(\.isImage) { return .image(old: body(old), new: body(new)) }
    if bodies.contains(where: { !$0.isText }) {
      return .binary(old: body(old)?.size, new: body(new)?.size)
    }
    guard let patch else {
      if case .present(let side)? = alone(old, new) {
        if let file = side.file { return .single(FileBody(file)) }
        if side.kind != .file { return .notFile(side.kind) }
      }
      return .unreadable
    }
    if item.status == .renamed, saysNothingChanged(patch) { return .renamedUnchanged }
    if patch.isEmpty { return .identical }
    return .text(patch: patch)
  }

  /// The one side of a change whose other side is absent; nil where both or neither are.
  private static func alone(_ old: ControlOutput.SideRead, _ new: ControlOutput.SideRead) -> ControlOutput.SideRead? {
    if case .absent = old { new } else if case .absent = new { old } else { nil }
  }

  /// Whether a patch says nothing changed at all: no hunk, no binary line and no mode change; what is left is empty
  /// or a rename's header.
  static func saysNothingChanged(_ patch: String) -> Bool {
    for line in patch.split(separator: "\n", omittingEmptySubsequences: true) {
      if line.hasPrefix("@@ ") || line.hasPrefix("GIT binary patch") || line.hasPrefix("old mode ")
        || line.hasPrefix("new mode ") || (line.hasPrefix("Binary files ") && line.hasSuffix(" differ"))
      {
        return false
      }
    }
    return true
  }

  /// Which versions lack a newline at their end, from the `\ No newline at end of file` markers.
  static func noNewline(in patch: String) -> NoNewlineNote? {
    var old = false
    var new = false
    var previous: Character?
    for line in patch.split(separator: "\n", omittingEmptySubsequences: false) {
      if line.hasPrefix("\\ No newline") {
        switch previous {
        case "-": old = true
        case "+": new = true
        case " ": old = true; new = true
        default: break
        }
      }
      previous = line.first
    }
    switch (old, new) {
    case (true, true): return .both
    case (true, false): return .old
    case (false, true): return .new
    default: return nil
    }
  }
}

/// The requests that read a change, its whole bodies and the file behind it.
public enum ChangeReads {
  private static func ref(_ side: ControlOutput.ChangeSide) -> ControlInput.SideRef {
    switch side {
    case .present(let side): .present(.init(path: side.path))
    case .outOfScope: .outOfScope
    default: .absent
    }
  }

  private static func group(_ section: ChangeSection) -> ControlInput.ChangeGroup {
    switch section {
    case .staged: .staged
    case .unstaged: .unstaged
    default: .untracked
    }
  }

  private static func endpoint(_ endpoint: ControlOutput.ComparisonEndpoint) -> ControlInput.ComparisonEndpoint {
    .init(branch: endpoint.branch, commit: endpoint.commit, remote: endpoint.remote, empty: endpoint.empty)
  }

  private static func parent(_ commit: CommitRef) -> Tristate<String> {
    commit.parent.map { .value($0) } ?? .null
  }

  /// The request that reads `item` from `origin`: its file live for a path in conflict, else its patch.
  public static func read(project: String, item: ChangeItem, origin: ChangeOrigin) -> ControlInput.BrowseBody? {
    if case .conflicted(let change) = item.entry {
      return .readProjectFile(.init(project: project, worktree: origin.worktree, path: change.path))
    }
    guard let sides = item.sides else { return nil }
    let change = ControlInput.ComparedChangeRef(old: ref(sides.old), new: ref(sides.new))
    switch (origin, item.section) {
    case (.worktree(let worktree), .staged), (.worktree(let worktree), .unstaged),
      (.worktree(let worktree), .untracked):
      return .readProjectChange(
        .init(
          project: project, worktree: worktree,
          change: .init(group: group(item.section), old: change.old, new: change.new)))
    case (.comparison(let left, let right, let base), _):
      return .readProjectComparisonChange(
        .init(
          project: project, left: endpoint(left), right: endpoint(right), base: base, change: change))
    case (.commit(let commit), _):
      return .readProjectCommitChange(
        .init(project: project, commit: commit.commit, parent: parent(commit), change: change))
    default:
      return nil
    }
  }

  /// Whether `event` answers the read of `item` from `origin`.
  public static func answers(_ event: ControlOutput.Event, project: String, item: ChangeItem, origin: ChangeOrigin)
    -> Bool
  {
    switch (event, origin) {
    case (.projectFile(let reply), _):
      if case .conflicted(let change) = item.entry { return reply.project == project && reply.path == change.path }
      return false
    case (.projectChange(let reply), .worktree):
      return reply.project == project && reply.group.rawValue == item.section.rawValue
    case (.projectComparisonChange(let reply), .comparison(let left, let right, let base)):
      return reply.project == project && reply.left.branch == left.branch && reply.left.commit == left.commit
        && reply.right.branch == right.branch && reply.right.commit == right.commit && reply.base == base
    case (.projectCommitChange(let reply), .commit(let commit)):
      return reply.project == project && reply.commit == commit.commit && reply.parent == commit.parent
    default:
      return false
    }
  }

  private static func version(_ side: ControlOutput.SideRead) -> ControlInput.SideVersion? {
    guard case .present(let present) = side, present.kind == .file else { return nil }
    switch present.source {
    case .live(let live): return .present(.init(source: .live(.init(rootId: live.rootId, version: live.version))))
    case .index(let index): return .present(.init(source: .index(.init(worktree: index.worktree, blob: index.blob))))
    case .commit(let commit):
      return .present(
        .init(
          source: .commit(
            .init(commit: commit.commit, branch: commit.branch.map { .value($0) } ?? .absent, blob: commit.blob))))
    default: return nil
    }
  }

  /// The request for the whole bodies a patch was made from, naming the versions its reply reported; nil where there
  /// is nothing to expand them from (a side that is not a file, a path in conflict).
  public static func bodies(
    project: String, item: ChangeItem, origin: ChangeOrigin, old: ControlOutput.SideRead, new: ControlOutput.SideRead
  ) -> ControlInput.BrowseBody? {
    guard case .some(let oldVersion) = version(old), case .some(let newVersion) = version(new),
      let sides = item.sides
    else { return nil }
    let change = ControlInput.ComparedChangeRef(old: ref(sides.old), new: ref(sides.new))
    switch (origin, item.section) {
    case (.worktree(let worktree), .staged), (.worktree(let worktree), .unstaged):
      return .readProjectChangeBodies(
        .init(
          project: project, worktree: worktree,
          change: .init(group: group(item.section), old: change.old, new: change.new),
          old: oldVersion, new: newVersion))
    case (.comparison(let left, let right, let base), _):
      return .readProjectComparisonChangeBodies(
        .init(
          project: project, left: endpoint(left), right: endpoint(right), base: base, change: change, old: oldVersion,
          new: newVersion))
    case (.commit(let commit), _):
      return .readProjectCommitChangeBodies(
        .init(
          project: project, commit: commit.commit, parent: parent(commit), change: change, old: oldVersion,
          new: newVersion))
    default:
      return nil
    }
  }

  /// The refusals that mean the same: this change has no whole sides to expand, however often it is asked for.
  public static func neverDelivers(_ failure: BrowseFailure) -> Bool {
    guard case .daemon(let error) = failure else { return false }
    switch error.code {
    case "unsupported_file_type", "invalid_change", "clean_filtered": return true
    case "limit_exceeded": return ["file_bytes", "patch_bytes", "reply_bytes"].contains(error.params["limit"] ?? "")
    default: return false
    }
  }

  /// Where the file behind a change is read from, for opening it whole in the file viewer: its new side's source,
  /// else its old side's; the file on disk, the index, or the commit.
  public struct FileSource: Equatable, Sendable {
    public var worktree: String?
    public var path: String
    public var from: ControlInput.ReadFrom?
  }

  public static func fileSource(_ item: ChangeItem, origin: ChangeOrigin) -> FileSource? {
    if case .conflicted(let change) = item.entry {
      return FileSource(worktree: origin.worktree, path: change.path, from: nil)
    }
    guard let sides = item.sides else { return nil }
    let side: ControlOutput.ChangeSide.Present
    if case .present(let new) = sides.new, new.kind == .file {
      side = new
    } else if case .present(let old) = sides.old, old.kind == .file {
      side = old
    } else {
      return nil
    }
    switch side.source {
    case .live: return FileSource(worktree: origin.worktree, path: side.path, from: nil)
    case .index(let index): return FileSource(worktree: index.worktree, path: side.path, from: .index)
    case .commit(let commit):
      return FileSource(worktree: nil, path: side.path, from: .commit(.init(commit: commit.commit)))
    default: return nil
    }
  }
}
