import Foundation

/// The terminal emulator a `TerminalStream` draws into: the app's own interface to whatever engine parses and draws
/// the output, so the engine can be replaced. The stream owns everything about the daemon (the attach, the replay
/// mark, acknowledgements, answers and sizes); the engine only parses, lays out and draws, and reports back what the
/// person and the program did:
///
/// - what the person typed, pasted or pressed (keys, an input method's text, mouse reports) through
///   `TerminalStream.typed(_:)`;
/// - what the emulator answers to the program while it parses (`feed(_:)`), through `TerminalStream.answered(_:)`,
///   called before `feed(_:)` returns. Anything it sends on its own outside a feed (a focus report, a paste it
///   brackets itself) also goes to `answered(_:)`, which tells the two apart;
/// - the text a program asks to copy (OSC 52 writes only: a read is never answered and a clear is left alone),
///   through `TerminalStream.programCopied(_:)`, never for output fed as `settled` (the paint, a saved preview),
///   which was written before the attach.
@MainActor
public protocol TerminalEngine: AnyObject {
  /// Parses `data` as the program's output, synchronously. `settled` output is the paint or a saved preview: what it
  /// asks to copy is ignored.
  func feed(_ data: Data, settled: Bool)
  /// Lays the screen out at `cols` by `rows`, before the output that follows is parsed. Called with the size the
  /// daemon says the terminal has, or, against a daemon that says none, with the grid the view fits.
  func layOut(cols: Int, rows: Int)
  /// Pastes `text` as the person's paste: bracketed when the program has bracketed paste on, and reported through
  /// `TerminalStream.answered(_:)` (outside a feed, so as input).
  func paste(_ text: String)
  /// The stream's `pathLinks` changed what is a link (an answer arrived, or the terminal was drawn afresh): read the
  /// links on screen again and draw them. The engine reads its rows into `TerminalPathLinks.segments`, draws the cells
  /// it answers as links, and on a tap asks `TerminalPathLinks.target` for the link there and opens it.
  func linksChanged()
}

extension TerminalEngine {
  public func linksChanged() {}
}

/// A terminal's size in character cells.
public struct TerminalGrid: Equatable, Sendable {
  public var cols: Int
  public var rows: Int

  public init(cols: Int, rows: Int) {
    self.cols = cols
    self.rows = rows
  }

  /// Whether the daemon takes this size: 2 to 1,000 columns and 1 to 500 rows.
  public var isSupported: Bool { (2...1000).contains(cols) && (1...500).contains(rows) }
}

/// What the terminal shows, which the daemon answers a program's colour and size queries with while this client's
/// display counts: colours as `#rrggbb`, and a cell's size in whole pixels when known.
public struct TerminalDisplay: Equatable, Sendable {
  public var foreground: String
  public var background: String
  public var cursor: String
  public var cellWidth: Int?
  public var cellHeight: Int?

  public init(foreground: String, background: String, cursor: String, cellWidth: Int? = nil, cellHeight: Int? = nil) {
    self.foreground = foreground
    self.background = background
    self.cursor = cursor
    self.cellWidth = cellWidth
    self.cellHeight = cellHeight
  }
}
