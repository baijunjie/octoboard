import Foundation

/// What a tap on a link in the terminal opens.
public enum TerminalLinkTarget: Equatable, Sendable {
  case path(PathLinkTarget)
  case web(URL)
}

/// A link on the rows shown, a file path or a web address: what it opens and the cells it fills there, one segment per row.
public struct ShownTerminalLink: Equatable, Sendable {
  public var target: TerminalLinkTarget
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
    target: TerminalLinkTarget, segments: [LinkSegment], text: String, origin: LinkSegment? = nil, context: String = ""
  ) {
    self.target = target
    self.segments = segments
    self.text = text
    self.origin = origin ?? segments.first
    self.context = context
  }

  /// The link over `cells`, which may run onto rows around `from` to `to`, read through `rowAt`; nil with none of them
  /// on those rows.
  init?(target: TerminalLinkTarget, cells: [LinkSegment], _ rowAt: (Int) -> TerminalRow?, from: Int, to: Int) {
    let segments = cells.filter { $0.y >= from && $0.y <= to }
    guard !segments.isEmpty else { return nil }
    // The text of every cell it fills, those on rows read around the ones asked for too.
    let text = cells.map { segment in
      guard let row = rowAt(segment.y)?.cells else { return "" }
      let start = min(segment.col, row.count)
      return row[start..<min(segment.col + segment.width, row.count)].joined()
    }
    .joined()
    let origin = cells.first ?? segments[0]
    // The row above where it starts, which has stopped changing by the time a link is printed below it, and its own
    // row up to its end: what follows it on that row may still be printed.
    let above = rowAt(origin.y - 1)?.cells.joined() ?? ""
    let own = rowAt(origin.y).map { $0.cells.prefix(origin.col + origin.width).joined() } ?? ""
    self.init(target: target, segments: segments, text: text, origin: origin, context: above + "\n" + own)
  }

  /// The web links as shown on rows `from` to `to`, read through `rowAt`.
  public static func web(_ links: [WebLink], _ rowAt: (Int) -> TerminalRow?, from: Int, to: Int) -> [Self] {
    links.compactMap { Self(target: .web($0.url), cells: $0.segments, rowAt, from: from, to: to) }
  }

  /// The links of `layers` from top to bottom of the screen, without those that share a cell with a link of an earlier
  /// layer: a tap there opens the earlier one.
  public static func layered(_ layers: [[Self]]) -> [Self] {
    var kept: [Self] = []
    for layer in layers {
      let above = kept.flatMap(\.segments)
      kept += layer.filter { link in !link.segments.contains { cell in above.contains { $0.meets(cell) } } }
    }
    return kept.sorted { ($0.segments[0].y, $0.segments[0].col) < ($1.segments[0].y, $1.segments[0].col) }
  }

  /// The cells of `links` to draw, merged where links meet or overlap.
  public static func segments(of links: [Self]) -> [LinkSegment] {
    TerminalLines.mergeSegments(links.flatMap(\.segments))
  }

  /// Whether it fills column `col` of buffer line `y`.
  public func covers(y: Int, col: Int) -> Bool { segments.contains { $0.contains(y: y, col: col) } }

  /// What it opens, which tells it from the other links on screen unless it shows more than once.
  var name: Name {
    switch target {
    case .path(let target): .path(target.path, line: target.line)
    case .web(let url): .web(url)
    }
  }

  enum Name: Hashable {
    case path(String, line: Int?)
    case web(URL)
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

/// One element per link on screen, such as an accessibility element, kept across readings of the screen: a link
/// still shown keeps its element, updated in place, so VoiceOver's focus on it survives new output; only the elements
/// of new links are made and only those of links gone are dropped.
///
/// The buffer's rows are counted from the top of the scrollback, which drops its oldest rows once full, so the same
/// text can come to stand on a lower row number from one reading to the next. Links are paired so:
///
/// - A link whose target no other link on screen has, before and now, keeps its element by it, however far it
///   moved: focus going to a link of the same name and target does no harm, losing it on a live footer would.
/// - The rows' shift is the move most of those uniquely named links made. On a tie, the move upward wins (a full
///   scrollback renumbers rows lower), then the smaller one. Links that moved otherwise are left out of it but keep
///   their elements.
/// - Links that share a target are paired by where they start in the buffer, shifted. When a uniquely named
///   link confirms the shift, that place alone pairs them. When none does, rows are taken not to have moved, and the
///   text about the start must match too: the row above, and the link's own row up to its end. A link that did move
///   then lands on another's row number under other text, and gets a new element (focus leaves it) rather than the
///   other's.
///
/// The limits: with nothing to confirm the shift, links of the same name whose surroundings read the same can still
/// take each other's elements, being told apart by nothing on screen either. And when the uniquely named links that set
/// the shift moved otherwise than the shared ones (a live footer that is the only one), the place alone can give a
/// shared link another's element, or a new one.
public struct ShownTerminalLinkElements<Element> {
  public private(set) var elements: [Element] = []
  private var links: [ShownTerminalLink] = []

  public init() {}

  /// Takes the links now shown: `make` builds the element of a new one, `refresh` updates a kept one to its link as
  /// now read. Whether an element was added or dropped, which VoiceOver is to be told of.
  @discardableResult
  public mutating func update(
    _ next: [ShownTerminalLink], make: (ShownTerminalLink) -> Element, refresh: (Element, ShownTerminalLink) -> Void
  ) -> Bool {
    let before = Dictionary(grouping: zip(links, elements), by: { $0.0.name })
    let now = Dictionary(grouping: next, by: \.name)
    var unique: [ShownTerminalLink.Name: (held: ShownTerminalLink, shown: ShownTerminalLink)] = [:]
    for (name, held) in before where held.count == 1 {
      if let shown = now[name], shown.count == 1 { unique[name] = (held[0].0, shown[0]) }
    }
    let shift = Self.shift(Array(unique.values))
    let fingerprint = shift == nil
    var byName: [ShownTerminalLink.Name: Element] = [:]
    var bySpot: [ShownTerminalLink.Name: [ShownTerminalLink.Spot: Element]] = [:]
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
  private static func move(_ pair: (held: ShownTerminalLink, shown: ShownTerminalLink)) -> Int? {
    guard let from = pair.held.start?.y, let to = pair.shown.start?.y else { return nil }
    return to - from
  }

  /// How far the rows moved between two readings, from the links named once in both: the move most of them made, or
  /// nil when none of them says. On a tie, the move upward wins, then the smaller one; each move ranks differently, so
  /// the answer does not depend on the order the moves are counted in.
  static func shift(_ pairs: [(held: ShownTerminalLink, shown: ShownTerminalLink)]) -> Int? {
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
