import Foundation
import Observation
import OctoboardProtocol

/// One change open in the change viewer ("Opening a change" in `docs/product/project-pane-git-change-viewer.md`): read
/// on demand from its worktree, the two commits of a comparison or one commit, and its collapsed lines expanded from
/// the change's whole bodies when asked for, 20 lines at a separator or the whole file.
@MainActor
@Observable
public final class ChangeViewerModel {
  public enum State: Equatable, Sendable {
    case loading
    case loaded(LoadedChange)
    /// A path in conflict, shown as its file on disk with its conflict markers.
    case conflict(FileBody)
    /// The read failed; what the list said of the change stays beside the reason.
    case failed(BrowseFailure)
    /// The connection was lost before anything was shown; the change is read again once it is back.
    case disconnected
  }

  /// The whole file of a change with no lines to draw, as its read stands.
  public enum Whole: Equatable, Sendable {
    case loading
    /// The new side, classified as a file read for itself is.
    case shown(FileBody)
    /// The read failed: the stand-in stays, with why.
    case failed(BrowseFailure)
    /// The daemon does not deliver the file whole, or the two sides turned out to differ.
    case unavailable
    /// The change moved on since it was read.
    case changed
  }

  /// Where the expansion of a diff's unchanged lines stands.
  public enum Expansion: Equatable, Sendable {
    /// The whole bodies are not read yet.
    case collapsed
    case loading
    /// The bodies are read; `diff` holds what is revealed.
    case expanded
    /// The read failed; asking again reads again.
    case failed(BrowseFailure)
    /// The daemon does not deliver the whole file for this change, or it is too large.
    case unavailable
    /// The change moved on since its patch was read.
    case changed
  }

  public private(set) var item: ChangeItem
  public let origin: ChangeOrigin
  public private(set) var state: State = .loading
  public private(set) var expansion: Expansion = .collapsed
  /// The loaded text diff with its separators, nil for a change that is no text diff of two files or whose patch is
  /// still being read into one.
  public private(set) var diff: DiffExpansion?
  /// The run whose expansion read the bodies, for the separator to say so (or that the read failed).
  public private(set) var askedRun: Int?
  /// The whole file of a change with no lines to draw (`ChangePresentation.showsWholeFile`), read once as it opens
  /// ("A change with no lines to draw shows the file itself" in `docs/product/project-pane-git-change-viewer.md`); nil
  /// for any other change and for one with nothing to read the file from (a side that is no file), which shows its
  /// stand-in alone.
  public private(set) var whole: Whole?
  /// Set when a read found the change's worktree gone, which closes the viewer.
  public private(set) var worktreeGone = false

  @ObservationIgnored private let client: DeviceClient
  @ObservationIgnored private let project: String
  @ObservationIgnored private var started = false
  /// Set when a read brought a change with no lines to draw, whose whole file is read next.
  @ObservationIgnored private var readsWhole = false
  /// The slots this viewer's reads go in, its change's and its whole bodies', so a newer read supersedes only its own
  /// older one.
  @ObservationIgnored let slot = FilesSlot.viewer()
  @ObservationIgnored private let bodiesSlot = FilesSlot.viewer()

  public init(client: DeviceClient, project: String, item: ChangeItem, origin: ChangeOrigin) {
    self.client = client
    self.project = project
    self.item = item
    self.origin = origin
  }

  /// Takes the listing's newer version of the change; a different version is read again, keeping what is shown until
  /// the answer is in.
  public func listed(_ newer: ChangeItem) async {
    guard newer.versions != item.versions else { return }
    item = newer
    await load()
  }

  public func start() async {
    guard !started else { return }
    started = true
    await load()
  }

  /// Reads the change; what is shown stays until the answer is in.
  public func load(askedByPerson: Bool = false) async {
    guard let body = ChangeReads.read(project: project, item: item, origin: origin) else {
      state = .failed(.unreadable)
      return
    }
    if case .failed = state { state = .loading }
    let current = item
    let result = await client.fetch(
      body, slot: slot, askedByPerson: askedByPerson ? true : nil)
    guard current.key == item.key else { return }
    switch result {
    case .success(let event):
      accept(event, for: current)
      if readsWhole {
        readsWhole = false
        await readWhole()
      }
    case .failure(let failure):
      if failure.isWorktreeGone, origin.isWorktreeOrigin {
        worktreeGone = true
      } else if failure == .connectionLost {
        if case .loading = state { state = .disconnected }
      } else {
        state = .failed(failure)
      }
    case nil: break
    }
  }

  private func accept(_ event: ControlOutput.Event, for item: ChangeItem) {
    guard ChangeReads.answers(event, project: project, item: item, origin: origin) else { return }
    switch event {
    case .projectFile(let reply):
      state = .conflict(FileBody(reply.file))
    case .projectChange(let reply):
      read(item, reply.old, reply.new, reply.patch)
    case .projectComparisonChange(let reply):
      read(item, reply.old, reply.new, reply.patch)
    case .projectCommitChange(let reply):
      read(item, reply.old, reply.new, reply.patch)
    default:
      break
    }
  }

  private func read(
    _ item: ChangeItem, _ old: ControlOutput.SideRead, _ new: ControlOutput.SideRead,
    _ patch: ControlOutput.FileContent?
  ) {
    let loaded = LoadedChange(item: item, old: old, new: new, patch: patch)
    // A change read again at other versions is drawn with its lines collapsed again.
    if case .loaded(let held) = state, held.old == old, held.new == new, held.patch == loaded.patch {
      // The same change: its whole file is read again only where that read failed (the connection is back).
      if case .failed = whole { readsWhole = true }
      return
    }
    state = .loaded(loaded)
    expansion = .collapsed
    askedRun = nil
    if !loaded.presentation.showsWholeFile { whole = nil }
    readsWhole = loaded.presentation.showsWholeFile
    prepareDiff(of: loaded)
  }

  /// Reads the whole file of a change with no lines to draw, keeping what is shown until the answer is in. The sides
  /// are held to the same text, as the stand-in says they are.
  private func readWhole() async {
    guard case .loaded(let loaded) = state, loaded.presentation.showsWholeFile,
      let body = ChangeReads.bodies(project: project, item: item, origin: origin, old: loaded.old, new: loaded.new)
    else {
      whole = nil
      return
    }
    if whole == nil { whole = .loading }
    let result = await client.fetch(body, slot: bodiesSlot)
    guard case .loaded(let now) = state, now == loaded else { return }
    switch result {
    case .success(let event):
      guard let files = Self.files(of: event) else {
        whole = .unavailable
        return
      }
      whole = LoadedChange.text(files.0) == LoadedChange.text(files.1) ? .shown(FileBody(files.1)) : .unavailable
    case .failure(let failure):
      if ChangeReads.neverDelivers(failure) {
        whole = .unavailable
      } else if failure.isChanging || failure.code == "source_changed" {
        whole = .changed
      } else if failure.isWorktreeGone, origin.isWorktreeOrigin {
        worktreeGone = true
      } else {
        whole = .failed(failure)
      }
    case nil:
      // Given up for a newer read: content not to be had, rather than a wait nothing would end.
      whole = .unavailable
    }
  }

  /// Reads the patch into its separators, off the main actor where it is large.
  private func prepareDiff(of loaded: LoadedChange) {
    diff = nil
    guard case .text(let patch) = loaded.presentation, canExpand else { return }
    let lines = Self.fileLines(loaded.old)
    guard patch.utf8.count >= 100_000 else {
      diff = DiffExpansion(patch: UnifiedPatch(parsing: patch), fileLines: lines)
      return
    }
    Task {
      let parsed = await Task.detached { DiffExpansion(patch: UnifiedPatch(parsing: patch), fileLines: lines) }.value
      if case .loaded(let now) = state, now == loaded, expansion == .collapsed { diff = parsed }
    }
  }

  private static func fileLines(_ side: ControlOutput.SideRead) -> Int? {
    if case .present(let present) = side { present.lines } else { nil }
  }

  /// The file the change shows whole, as a file opened for itself is shown ("What it shows" in
  /// `docs/product/project-pane-git-change-viewer.md`): an untracked one, the version inside the project of a rename
  /// across its boundary, and, once read, the file of a change with no lines to draw; nil for any other change and for a
  /// path in conflict, whose file is shown as its source.
  public var wholeBody: FileBody? {
    guard case .loaded(let loaded) = state else { return nil }
    switch loaded.presentation {
    case .single(let body): return body
    case .restricted(_, _, let shown): return shown
    case .identical, .renamedUnchanged: if case .shown(let body)? = whole { return body } else { return nil }
    default: return nil
    }
  }

  /// Whether the loaded diff offers to show its unchanged lines: a text diff of two files.
  public var canExpand: Bool {
    guard case .loaded(let loaded) = state, case .text = loaded.presentation else { return false }
    return ChangeReads.bodies(project: project, item: item, origin: origin, old: loaded.old, new: loaded.new) != nil
      && expansion != .unavailable && expansion != .changed
  }

  /// Reveals part of a run of unchanged lines by the control used, reading both sides whole first where that has not
  /// been done.
  public func reveal(_ run: Int, _ control: DiffExpansion.Control) async {
    await expand(run: run) { $0.reveal(run, control) }
  }

  /// Reveals every unchanged line, the way "Show whole file" does.
  public func expand() async {
    await expand(run: nil) { $0.revealAll() }
  }

  private func expand(run: Int?, _ reveal: @escaping @Sendable (inout DiffExpansion) -> Void) async {
    guard canExpand, case .loaded(let loaded) = state, let current = diff else { return }
    if expansion == .loading { return }
    if expansion == .expanded {
      expansion = .loading
      askedRun = run
      let updated = await Task.detached(priority: .userInitiated) {
        var updated = current
        reveal(&updated)
        return updated
      }.value
      guard case .loaded(let now) = state, now == loaded, expansion == .loading else { return }
      diff = updated
      expansion = .expanded
      return
    }
    guard
      let body = ChangeReads.bodies(project: project, item: item, origin: origin, old: loaded.old, new: loaded.new)
    else {
      expansion = .unavailable
      return
    }
    expansion = .loading
    askedRun = run
    let result = await client.fetch(body, slot: bodiesSlot, askedByPerson: true)
    guard case .loaded(let now) = state, now == loaded else { return }
    switch result {
    case .success(let event):
      guard let bodies = Self.bodies(of: event) else {
        expansion = .unavailable
        return
      }
      let provided = await Task.detached(priority: .userInitiated) { () -> DiffExpansion? in
        var provided = current
        guard provided.provide(old: bodies.0, new: bodies.1) else { return nil }
        reveal(&provided)
        return provided
      }
      .value
      guard case .loaded(let later) = state, later == loaded else { return }
      guard let provided else {
        expansion = .unavailable
        return
      }
      diff = provided
      expansion = .expanded
    case .failure(let failure):
      if ChangeReads.neverDelivers(failure) {
        expansion = .unavailable
      } else if failure.isChanging || failure.code == "source_changed" {
        expansion = .changed
      } else if failure.isWorktreeGone, origin.isWorktreeOrigin {
        worktreeGone = true
      } else {
        expansion = .failed(failure)
      }
    case nil:
      expansion = .collapsed
    }
  }

  private static func bodies(of event: ControlOutput.Event) -> (String, String)? {
    files(of: event).map { (LoadedChange.text($0.0), LoadedChange.text($0.1)) }
  }

  /// The two whole files a bodies reply holds; nil for another event or a side that is no file read.
  private static func files(of event: ControlOutput.Event) -> (ControlOutput.FileContent, ControlOutput.FileContent)? {
    let pair: (ControlOutput.SideRead, ControlOutput.SideRead)
    switch event {
    case .projectChangeBodies(let reply): pair = (reply.old, reply.new)
    case .projectComparisonChangeBodies(let reply): pair = (reply.old, reply.new)
    case .projectCommitChangeBodies(let reply): pair = (reply.old, reply.new)
    default: return nil
    }
    guard case .present(let old) = pair.0, let oldFile = old.file, case .present(let new) = pair.1,
      let newFile = new.file
    else { return nil }
    return (oldFile, newFile)
  }

  /// The connection is back: read the change again.
  public func reconnected() async {
    await load()
  }
}

extension ChangeOrigin {
  fileprivate var isWorktreeOrigin: Bool {
    if case .worktree = self { true } else { false }
  }
}
