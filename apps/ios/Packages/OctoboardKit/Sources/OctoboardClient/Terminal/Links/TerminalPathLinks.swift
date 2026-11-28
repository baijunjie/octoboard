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

  /// The cells of `links` to draw, merged where links meet or overlap.
  public static func segments(of links: [ShownPathLink]) -> [LinkSegment] {
    TerminalLines.mergeSegments(links.flatMap(\.segments))
  }

  /// The links on rows `from` to `to` that the daemon found, each with its target and its cells on those rows, for
  /// the engine to draw and to expose one by one to VoiceOver. It also notes which paths are on screen, and asks about
  /// the ones it has no answer for.
  public func links(_ rowAt: @escaping (Int) -> TerminalRow?, from: Int, to: Int) -> [ShownPathLink] {
    let matches = PathLinks.matches(rowAt, from: from, to: to, windows: windows())
    let paths = matches.map(\.path)
    cache.setVisible(paths)
    cache.want(paths)
    return PathLinks.found(matches) { cache.answer($0) != nil }.compactMap { match in
      let segments = match.segments.filter { $0.y >= from && $0.y <= to }
      guard !segments.isEmpty, let answer = cache.answer(match.path) else { return nil }
      // The text of every cell it fills, those on rows read around the ones asked for too.
      let text = match.segments.map { segment in
        guard let cells = rowAt(segment.y)?.cells else { return "" }
        let start = min(segment.col, cells.count)
        return cells[start..<min(segment.col + segment.width, cells.count)].joined()
      }
      .joined()
      let origin = match.segments.first ?? segments[0]
      // The row above where it starts, which has stopped changing by the time a link is printed below it, and its own
      // row up to its end: what follows it on that row may still be printed.
      let above = rowAt(origin.y - 1)?.cells.joined() ?? ""
      let own = rowAt(origin.y).map { $0.cells.prefix(origin.col + origin.width).joined() } ?? ""
      let context = above + "\n" + own
      return ShownPathLink(
        target: PathLinkTarget(path: match.path, line: match.line, answer: answer), segments: segments, text: text,
        origin: origin, context: context)
    }
  }

  /// The link at column `col` of buffer line `y`, if the daemon found one there.
  public func target(_ rowAt: @escaping (Int) -> TerminalRow?, y: Int, col: Int) -> PathLinkTarget? {
    let matches = PathLinks.matches(rowAt, from: y, to: y, windows: windows())
    for match in PathLinks.found(matches, { cache.answer($0) != nil })
    where match.segments.contains(where: { $0.y == y && $0.col <= col && col < $0.col + $0.width }) {
      guard let answer = cache.answer(match.path) else { continue }
      return PathLinkTarget(path: match.path, line: match.line, answer: answer)
    }
    return nil
  }

  /// Forgets every answer: the terminal is drawn afresh.
  public func clear() {
    cache.clear()
    onChange?()
  }
}

/// A path link on the rows shown: what it opens and the cells it fills there, one segment per row.
public struct ShownPathLink: Equatable, Sendable {
  public var target: PathLinkTarget
  public var segments: [LinkSegment]
  /// The text its cells show, which is its name for VoiceOver, so the name matches what is on screen.
  public var text: String
  /// Its first segment in the buffer, on a row read around those shown too: where it starts even once its first row
  /// has scrolled out of those shown.
  public var origin: LinkSegment?
  /// The text about where it starts (the row above, and its own row up to its end), which tells it from another link
  /// of the same name when the rows' numbers alone cannot.
  public var context: String

  public init(
    target: PathLinkTarget, segments: [LinkSegment], text: String, origin: LinkSegment? = nil, context: String = ""
  ) {
    self.target = target
    self.segments = segments
    self.text = text
    self.origin = origin ?? segments.first
    self.context = context
  }

  /// Its path and line, which tell it from the other links on screen unless it shows more than once.
  var name: Name { Name(path: target.path, line: target.line) }

  struct Name: Hashable {
    var path: String
    var line: Int?
  }

  /// Where it starts in the buffer: the first cell of its origin, whether or not that row is still shown.
  var start: Place? { origin.map { Place(y: $0.y, col: $0.col) } }

  struct Place: Hashable {
    var y: Int
    var col: Int
  }

  /// Where it starts, `shift` rows on, with the text about it when `fingerprint` asks for it.
  func spot(shift: Int, fingerprint: Bool) -> Spot? {
    start.map { Spot(y: $0.y + shift, col: $0.col, context: fingerprint ? context : nil) }
  }

  struct Spot: Hashable {
    var y: Int
    var col: Int
    var context: String?
  }
}

/// One element per path link on screen, such as an accessibility element, kept across readings of the screen: a link
/// still shown keeps its element, updated in place, so VoiceOver's focus on it survives new output; only the elements
/// of new links are made and only those of links gone are dropped.
///
/// The buffer's rows are counted from the top of the scrollback, which drops its oldest rows once full, so the same
/// text can come to stand on a lower row number from one reading to the next. Links are paired so:
///
/// - A link whose path and line no other link on screen has, before and now, keeps its element by them, however far it
///   moved: focus going to a link of the same name and target does no harm, losing it on a live footer would.
/// - The rows' shift is the move most of those uniquely named links made. On a tie, the move upward wins (a full
///   scrollback renumbers rows lower), then the smaller one. Links that moved otherwise are left out of it but keep
///   their elements.
/// - Links that share a path and line are paired by where they start in the buffer, shifted. When a uniquely named
///   link confirms the shift, that place alone pairs them. When none does, rows are taken not to have moved, and the
///   text about the start must match too: the row above, and the link's own row up to its end. A link that did move
///   then lands on another's row number under other text, and gets a new element (focus leaves it) rather than the
///   other's.
///
/// The limits: with nothing to confirm the shift, links of the same name whose surroundings read the same can still
/// take each other's elements, being told apart by nothing on screen either. And when the uniquely named links that set
/// the shift moved otherwise than the shared ones (a live footer that is the only one), the place alone can give a
/// shared link another's element, or a new one.
public struct ShownPathLinkElements<Element> {
  public private(set) var elements: [Element] = []
  private var links: [ShownPathLink] = []

  public init() {}

  /// Takes the links now shown: `make` builds the element of a new one, `refresh` updates a kept one to its link as
  /// now read. Whether an element was added or dropped, which VoiceOver is to be told of.
  @discardableResult
  public mutating func update(
    _ next: [ShownPathLink], make: (ShownPathLink) -> Element, refresh: (Element, ShownPathLink) -> Void
  ) -> Bool {
    let before = Dictionary(grouping: zip(links, elements), by: { $0.0.name })
    let now = Dictionary(grouping: next, by: \.name)
    var unique: [ShownPathLink.Name: (held: ShownPathLink, shown: ShownPathLink)] = [:]
    for (name, held) in before where held.count == 1 {
      if let shown = now[name], shown.count == 1 { unique[name] = (held[0].0, shown[0]) }
    }
    let shift = Self.shift(Array(unique.values))
    let fingerprint = shift == nil
    var byName: [ShownPathLink.Name: Element] = [:]
    var bySpot: [ShownPathLink.Name: [ShownPathLink.Spot: Element]] = [:]
    for (name, held) in before {
      if unique[name] != nil {
        byName[name] = held[0].1
        continue
      }
      for (link, element) in held {
        guard let spot = link.spot(shift: shift ?? 0, fingerprint: fingerprint) else { continue }
        if bySpot[name, default: [:]][spot] == nil { bySpot[name, default: [:]][spot] = element }
      }
    }
    var kept = 0
    elements = next.map { link in
      let element =
        byName.removeValue(forKey: link.name)
        ?? link.spot(shift: 0, fingerprint: fingerprint).flatMap { bySpot[link.name]?.removeValue(forKey: $0) }
      if let element {
        kept += 1
        refresh(element, link)
        return element
      }
      return make(link)
    }
    let changed = kept != next.count || kept != links.count
    links = next
    return changed
  }

  /// How far a link named once in both readings moved, if both say where it starts.
  private static func move(_ pair: (held: ShownPathLink, shown: ShownPathLink)) -> Int? {
    guard let from = pair.held.start?.y, let to = pair.shown.start?.y else { return nil }
    return to - from
  }

  /// How far the rows moved between two readings, from the links named once in both: the move most of them made, or
  /// nil when none of them says. On a tie, the move upward wins, then the smaller one; each move ranks differently, so
  /// the answer does not depend on the order the moves are counted in.
  static func shift(_ pairs: [(held: ShownPathLink, shown: ShownPathLink)]) -> Int? {
    var counts: [Int: Int] = [:]
    for pair in pairs {
      if let move = move(pair) { counts[move, default: 0] += 1 }
    }
    func rank(_ entry: (key: Int, value: Int)) -> (Int, Int, Int) {
      (entry.value, entry.key < 0 ? 1 : 0, -abs(entry.key))
    }
    return counts.max { rank($0) < rank($1) }?.key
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
