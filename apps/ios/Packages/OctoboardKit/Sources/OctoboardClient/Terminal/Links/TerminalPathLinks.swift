import Foundation
import OctoboardProtocol

/// What the daemon has said the terminal's candidate paths name, ported from the desktop window's `PathLinkCache`
/// (`terminal/links/pathLinks.ts`): candidates on screen are asked about once, gathered for a moment into one batch of
/// at most 64, with at most two requests out at a time; a path that has left the screen by then is not asked about. An
/// answer is kept for 30 seconds for a path found and 10 for one that was not. Until an answer arrives, or if the path
/// is not one, it is no link. `onChange` runs when an answer makes a path a link or stops it being one.
@MainActor
public final class PathLinkCache {
  public nonisolated static let maxProbedPaths = 64
  public nonisolated static let probeDelay: Duration = .milliseconds(120)
  public nonisolated static let maxProbesInFlight = 2
  public nonisolated static let foundTTL: TimeInterval = 30
  public nonisolated static let noneTTL: TimeInterval = 10
  /// The most answers kept; past it the oldest half goes.
  public nonisolated static let maxEntries = 2000

  public typealias Probe = @MainActor ([String]) async throws -> [PathAnswer]

  private struct Entry {
    var answer: PathAnswer
    var at: Date
  }

  private var entries: [String: Entry] = [:]
  private var asking: Set<String> = []
  private var queued: [String] = []
  private var visible: Set<String>?
  private var timer: Task<Void, Never>?
  private var inFlight = 0
  private var generation = 0
  private let probe: Probe
  private let now: () -> Date
  private let delay: Duration
  public var onChange: (() -> Void)?

  public init(probe: @escaping Probe, now: @escaping () -> Date = Date.init, delay: Duration = probeDelay) {
    self.probe = probe
    self.now = now
    self.delay = delay
  }

  /// What the daemon answered for a path it found; nil for one it did not or has not answered for.
  public func answer(_ path: String) -> PathAnswer? {
    guard let answer = entries[path]?.answer, answer.isLink else { return nil }
    return answer
  }

  /// Records which paths are on screen now, so that a queued one that has left it is dropped.
  public func setVisible(_ paths: some Sequence<String>) {
    visible = Set(paths)
  }

  /// Asks about the paths that have no recent answer and are not being asked about.
  public func want(_ paths: some Sequence<String>) {
    let now = now()
    for path in paths {
      if let entry = entries[path] {
        let ttl = entry.answer.isLink ? Self.foundTTL : Self.noneTTL
        if now.timeIntervalSince(entry.at) < ttl { continue }
      }
      guard asking.insert(path).inserted else { continue }
      queued.append(path)
    }
    schedule()
  }

  /// Forgets every answer and drops the ones still on their way.
  public func clear() {
    generation += 1
    timer?.cancel()
    timer = nil
    inFlight = 0
    entries = [:]
    asking = []
    queued = []
    visible = nil
  }

  private func schedule() {
    guard timer == nil, !queued.isEmpty, inFlight < Self.maxProbesInFlight else { return }
    let delay = delay
    timer = Task { [weak self] in
      try? await Task.sleep(for: delay)
      guard !Task.isCancelled, let self else { return }
      self.timer = nil
      self.flush()
    }
  }

  private func flush() {
    if let visible {
      for path in queued where !visible.contains(path) { asking.remove(path) }
      queued = queued.filter { visible.contains($0) }
    }
    while !queued.isEmpty, inFlight < Self.maxProbesInFlight {
      let batch = Array(queued.prefix(Self.maxProbedPaths))
      queued.removeFirst(batch.count)
      let generation = generation
      inFlight += 1
      Task { [weak self, probe] in
        let answers = try? await probe(batch)
        self?.answered(generation, batch, answers)
      }
    }
    schedule()
  }

  /// `answers` is nil for a probe that failed: what was known of a path then stays, and a path not known at all is
  /// taken not to be one.
  private func answered(_ generation: Int, _ batch: [String], _ answers: [PathAnswer]?) {
    guard generation == self.generation else { return }
    inFlight -= 1
    if entries.count > Self.maxEntries {
      let oldest = entries.sorted { $0.value.at < $1.value.at }.prefix(Self.maxEntries / 2)
      for (path, _) in oldest { entries.removeValue(forKey: path) }
    }
    var changed = false
    let at = now()
    for (index, path) in batch.enumerated() {
      asking.remove(path)
      let before = answer(path)
      let known = entries[path]?.answer
      let answer: PathAnswer =
        if let answers { index < answers.count ? answers[index] : .none } else { known ?? .none }
      entries[path] = Entry(answer: answer, at: at)
      if before != self.answer(path) { changed = true }
    }
    if changed { onChange?() }
    schedule()
  }
}

/// A terminal's file path links ("File paths" in `docs/product/terminal-links.md`): the engine hands it the rows it
/// shows, and draws the cells it answers as links; a tap on one gives the target to open. Kept with the terminal's
/// stream, so the daemon's answers survive the view coming and going, and cleared when the terminal is drawn afresh.
@MainActor
public final class TerminalPathLinks {
  public let cache: PathLinkCache
  /// Whether the daemon's host writes Windows paths.
  public var windows: () -> Bool
  /// Opens a link the person tapped; set by the view showing the terminal.
  public var open: ((PathLinkTarget) -> Void)?
  /// Runs when an answer changes what is a link, for the engine to draw them again.
  public var onChange: (() -> Void)? {
    didSet { cache.onChange = onChange }
  }

  public init(probe: @escaping PathLinkCache.Probe, windows: @escaping () -> Bool = { false }) {
    cache = PathLinkCache(probe: probe)
    self.windows = windows
  }

  public init(cache: PathLinkCache, windows: @escaping () -> Bool = { false }) {
    self.cache = cache
    self.windows = windows
  }

  /// The links on rows `from` to `to` that the daemon found, each with its target and its cells on those rows, for
  /// the engine to draw and to expose one by one to VoiceOver. It also notes which paths are on screen, and asks about
  /// the ones it has no answer for.
  public func links(_ rowAt: @escaping (Int) -> TerminalRow?, from: Int, to: Int) -> [ShownTerminalLink] {
    let matches = PathLinks.matches(rowAt, from: from, to: to, windows: windows())
    let paths = matches.map(\.path)
    cache.setVisible(paths)
    cache.want(paths)
    return PathLinks.found(matches) { cache.answer($0) != nil }.compactMap { match in
      guard let answer = cache.answer(match.path) else { return nil }
      return ShownTerminalLink(
        target: .path(PathLinkTarget(path: match.path, line: match.line, answer: answer)), cells: match.segments, rowAt,
        from: from, to: to)
    }
  }

  /// Forgets every answer: the terminal is drawn afresh.
  public func clear() {
    cache.clear()
    onChange?()
  }
}

/// What a tap on a path link opens, a client with no file manager of the host on its screen deciding as a remote window
/// of the desktop application does (`openPathTarget` with no host actions): a file of the project from its place there,
/// at the path's line; any other file (anywhere else on the host) by its path, read with `read_path_link`; a folder's
/// README or index file, without a line. Nothing for a folder with none, which is never a link here.
public enum PathLinkOpening: Equatable, Sendable {
  case projectFile(project: String, worktree: String?, path: String, line: Int?)
  case linkedFile(project: String?, path: String, line: Int?)

  public init?(_ target: PathLinkTarget, project: String?) {
    switch target.answer.kind {
    case .file:
      if let view = target.answer.view, let project {
        self = .projectFile(project: project, worktree: view.worktree, path: view.path, line: target.line)
      } else {
        self = .linkedFile(project: project, path: target.path, line: target.line)
      }
    case .directory:
      guard let view = target.answer.view, let project else { return nil }
      self = .projectFile(project: project, worktree: view.worktree, path: view.path, line: nil)
    case .none:
      return nil
    }
  }
}

extension DeviceClient {
  /// The project a terminal's paths are looked for in: its session's, or its shell terminal's; nil for a console
  /// session, whose relative paths have no root to be tried against.
  public func pathLinkProject(of target: String) -> String? {
    store.sessions[target]?.projectId ?? store.shellTerminals[target]?.projectId
  }

  /// Asks the daemon what each of `paths`, shown in `target`'s terminal, names.
  public func probePathLinks(_ paths: [String], of target: String) async throws -> [PathAnswer] {
    let event = try await request(.probePathLinks(.init(project: pathLinkProject(of: target), paths: paths)))
    guard case .pathLinks(let reply) = event else { return paths.map { _ in .none } }
    return reply.links.map(PathAnswer.init(remote:))
  }
}
