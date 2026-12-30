import Foundation

/// A diff whose runs of unchanged lines are revealed a step at a time ("Expanding the collapsed lines" in
/// `docs/product/project-pane-git-change-viewer.md`). It holds the patch as Git made it, one section of text hunks, and
/// which part of each run between and around the hunks has been revealed; the lines come from the change's whole bodies
/// (`provide(old:new:)`), read only once a run is first expanded. `display` is the patch with the revealed lines in its
/// hunks, `separators` the runs still hidden.
///
/// A run is numbered by the hunk after it: run 0 comes before the first hunk, run `hunks.count` after the last one.
public struct DiffExpansion: Equatable, Sendable {
  /// How many lines one expansion reveals.
  public static let step = 20
  /// The expansion of a run that reveals whatever is left of it, counting from the first.
  static let restAt = 3

  /// The control of a separator that was used.
  public enum Control: Hashable, Sendable {
    /// Reveals the lines at the run's top, which appear above the separator.
    case top
    /// Reveals the lines at the run's bottom, which appear below the separator.
    case bottom
    /// The separator's own text: reveals the whole of the run.
    case run
  }

  /// A run of unchanged lines the diff leaves out.
  public struct Separator: Equatable, Sendable {
    public var run: Int
    /// The lines of the run still hidden; nil for the run after the last hunk while the file's length is not known.
    public var hidden: Int?

    /// The controls it offers, in the order they are read: the 20 lines at the top and at the bottom of a run longer
    /// than that, the one control that reveals part of a shorter run, the run before the first hunk or after the last
    /// one. The separator's text, which reveals the whole run, comes after them.
    public var controls: [Control] {
      if run == 0 { return [.bottom] }
      if isLast { return [.top] }
      return (hidden ?? 0) > DiffExpansion.step ? [.top, .bottom] : [.top]
    }

    /// Whether it is the run after the last hunk.
    public private(set) var isLast = false

    public init(run: Int, hidden: Int?, isLast: Bool = false) {
      self.run = run
      self.hidden = hidden
      self.isLast = isLast
    }
  }

  private let section: UnifiedPatch.Section
  /// The lines of each side, once read.
  private var oldLines: [String] = []
  private var newLines: [String] = []
  private(set) public var hasBodies = false
  /// The number of lines of the old file, when the listing said.
  private let fileLines: Int?
  /// How many lines of each run are revealed at its top and at its bottom, and how many expansions it has had.
  private var top: [Int: Int] = [:]
  private var bottom: [Int: Int] = [:]
  private var steps: [Int: Int] = [:]

  /// The patch with the revealed lines in its hunks.
  public private(set) var display: UnifiedPatch
  /// The runs before each hunk of `display`.
  public private(set) var separators: [Separator] = []
  /// The run after the last hunk, nil where the file ends with it.
  public private(set) var trailing: Separator?

  /// The expansion of `patch`, or nil for one that is not one section of text hunks (a type change, a binary file, one
  /// with no hunk). `fileLines` is the old file's number of lines where the listing gave it.
  public init?(patch: UnifiedPatch, fileLines: Int? = nil) {
    guard patch.sections.count == 1, let section = patch.sections.first, !section.hunks.isEmpty, !section.isBinary
    else { return nil }
    self.section = section
    self.fileLines = fileLines
    display = patch
    rebuild()
  }

  /// The lines each hunk of `section` leaves out before it, as the patch alone says (none for a hunk that follows the
  /// one before it directly).
  public static func hiddenBefore(_ section: UnifiedPatch.Section) -> [Int] {
    var next = 1
    return section.hunks.map { hunk in
      let start = Self.first(hunk).old
      defer { next = start + hunk.oldCount }
      return max(0, start - next)
    }
  }

  /// Whether any run still has lines hidden or of unknown number.
  public var hasHidden: Bool {
    separators.contains { $0.hidden != 0 } || trailing != nil
  }

  /// The old and the new line the hunk shows first.
  private static func first(_ hunk: UnifiedPatch.Hunk) -> (old: Int, new: Int) {
    (hunk.oldCount == 0 ? hunk.oldStart + 1 : hunk.oldStart, hunk.newCount == 0 ? hunk.newStart + 1 : hunk.newStart)
  }

  /// The number of lines the run holds, nil where the file's length is not known.
  private func size(of run: Int) -> Int? {
    let hunks = section.hunks
    if run < hunks.count {
      let before = run == 0 ? 1 : Self.first(hunks[run - 1]).old + hunks[run - 1].oldCount
      return max(0, Self.first(hunks[run]).old - before)
    }
    guard let last = hunks.last, let total = hasBodies ? oldLines.count : fileLines else { return nil }
    return max(0, total - (Self.first(last).old + last.oldCount - 1))
  }

  private func hidden(_ run: Int) -> Int? {
    size(of: run).map { max(0, $0 - (top[run] ?? 0) - (bottom[run] ?? 0)) }
  }

  /// Takes the two sides' whole text; false for text the patch does not fit (the change moved on, a side that is no
  /// longer what the patch was made from), which leaves the diff as it was.
  public mutating func provide(old: String, new: String) -> Bool {
    let oldText = PatchExpansion.lines(old)
    let newText = PatchExpansion.lines(new)
    let hunks = section.hunks
    var oldNext = 1
    var newNext = 1
    for hunk in hunks {
      let (oldFirst, newFirst) = Self.first(hunk)
      guard oldFirst - oldNext == newFirst - newNext, oldFirst - 1 <= oldText.count else { return false }
      oldNext = oldFirst + hunk.oldCount
      newNext = newFirst + hunk.newCount
    }
    guard oldText.count - oldNext == newText.count - newNext, oldNext - 1 <= oldText.count else { return false }
    oldLines = oldText
    newLines = newText
    hasBodies = true
    rebuild()
    return true
  }

  /// Reveals part of `run` by `control`: the next 20 lines at the end `control` names, and on the third expansion
  /// of the run whatever is left. Does nothing before the bodies are provided.
  public mutating func reveal(_ run: Int, _ control: Control) {
    guard hasBodies, let hidden = hidden(run), hidden > 0 else { return }
    let count = (steps[run] ?? 0) + 1
    steps[run] = count
    let amount = control == .run || count >= Self.restAt ? hidden : min(hidden, Self.step)
    // The run before the first hunk grows from its bottom, the one after the last from its top.
    if run == 0 || (control == .bottom && run < section.hunks.count) {
      bottom[run, default: 0] += amount
    } else {
      top[run, default: 0] += amount
    }
    rebuild()
  }

  /// Reveals every run, leaving no separator.
  public mutating func revealAll() {
    guard hasBodies else { return }
    for run in 0...section.hunks.count {
      if run == 0 { bottom[run, default: 0] += hidden(run) ?? 0 } else { top[run, default: 0] += hidden(run) ?? 0 }
    }
    rebuild()
  }

  /// The context lines of `run` numbered from `oldFirst` and `newFirst`.
  private func context(_ range: Range<Int>, old oldFirst: Int, new newFirst: Int) -> [UnifiedPatch.Line] {
    range.compactMap { offset in
      guard oldFirst + offset - 1 < oldLines.count else { return nil }
      return UnifiedPatch.Line(
        kind: .context, text: oldLines[oldFirst + offset - 1], oldNumber: oldFirst + offset,
        newNumber: newFirst + offset)
    }
  }

  private mutating func rebuild() {
    let hunks = section.hunks
    var shown: [UnifiedPatch.Hunk] = []
    var runs: [Separator] = []
    // Append in place and count each completed hunk once. A whole-file expansion can join thousands of hunks.
    var needsCount = false
    func finish(_ tail: [UnifiedPatch.Line]) {
      guard !shown.isEmpty else { return }
      let last = shown.count - 1
      if !tail.isEmpty { shown[last].lines += tail }
      if needsCount || !tail.isEmpty { shown[last] = Self.counted(shown[last]) }
    }
    for (index, hunk) in hunks.enumerated() {
      let (oldFirst, newFirst) = Self.first(hunk)
      let above = hasBodies ? top[index] ?? 0 : 0
      let below = hasBodies ? bottom[index] ?? 0 : 0
      let left = (size(of: index) ?? 0) - above - below
      let lines = revealed(top: above, bottom: below, run: index, endsAt: oldFirst, newEnd: newFirst)
      if hasBodies, left == 0, !shown.isEmpty {
        let last = shown.count - 1
        shown[last].lines += lines.top
        shown[last].lines += lines.bottom
        shown[last].lines += hunk.lines
        needsCount = true
      } else {
        finish(lines.top)
        var next = hunk
        needsCount = !lines.bottom.isEmpty
        if needsCount { next.lines = lines.bottom + hunk.lines }
        shown.append(next)
        runs.append(Separator(run: index, hidden: left))
      }
    }
    // The run after the last hunk.
    let last = hunks.count
    let tail = revealed(top: hasBodies ? top[last] ?? 0 : 0, bottom: 0, run: last, endsAt: 0, newEnd: 0)
    finish(tail.top)
    let remaining = hidden(last)
    trailing = remaining == 0 ? nil : Separator(run: last, hidden: remaining, isLast: true)
    separators = runs
    var patch = section
    patch.hunks = shown
    display = UnifiedPatch(sections: [patch])
  }

  /// The revealed lines of run `run`: those at its top, which follow the hunk before it, and those at its bottom,
  /// which come before the hunk it ends at (`endsAt` and `newEnd` are that hunk's first old and new line).
  private func revealed(
    top above: Int, bottom below: Int, run: Int, endsAt oldEnd: Int, newEnd: Int
  ) -> (top: [UnifiedPatch.Line], bottom: [UnifiedPatch.Line]) {
    let hunks = section.hunks
    var topLines: [UnifiedPatch.Line] = []
    if above > 0, run > 0 {
      let previous = hunks[run - 1]
      let (oldFirst, newFirst) = Self.first(previous)
      topLines = context(0..<above, old: oldFirst + previous.oldCount, new: newFirst + previous.newCount)
    }
    var bottomLines: [UnifiedPatch.Line] = []
    if below > 0, run < hunks.count {
      bottomLines = context((-below)..<0, old: oldEnd, new: newEnd)
    }
    return (topLines, bottomLines)
  }

  /// `hunk` with its start, counts and header made from the lines it now holds.
  private static func counted(_ hunk: UnifiedPatch.Hunk) -> UnifiedPatch.Hunk {
    var result = hunk
    let olds = hunk.lines.compactMap(\.oldNumber)
    let news = hunk.lines.compactMap(\.newNumber)
    result.oldStart = olds.first ?? hunk.oldStart
    result.newStart = news.first ?? hunk.newStart
    result.oldCount = olds.count
    result.newCount = news.count
    result.header =
      "@@ -\(result.oldStart),\(result.oldCount) +\(result.newStart),\(result.newCount) @@"
      + (hunk.heading.isEmpty ? "" : " " + hunk.heading)
    return result
  }
}
