/// How the composer's height is shared out within the view it is in, so that the composer, as tall as it needs, stays
/// on screen and the view above it (the message list, the terminal) keeps what is left of it. The composer's least is
/// its fixed parts, a one-line field, the line counting the queued messages while any are queued, and a line of the
/// notes and notices while any show; where that leaves the view above a strip of at least a row, it keeps that strip,
/// else what is left. Only what is left once the strip and the least are taken is shared: the notes and notices first,
/// at most half of it, then the queued messages, listed only where a whole row of them fits in that and the count
/// line's room, then more lines of the field.
///
/// Nothing it is given may depend on what it shares out: the view's height is what the view is offered, not its own
/// height, which follows the composer's; the fixed parts are measured on their own; and the queue counts as its list's
/// content, at most the most the list grows to, not as the list's own height. Each of those fed back on itself made the
/// queue list come and go without end.
public struct ComposerBudget: Equatable, Sendable {
  /// How much of the top of the view the floating top bar covers.
  public static let barOverlap = 10.0
  /// The least the view above keeps: a row, below the floating top bar.
  public static let strip = 44 + barOverlap
  /// The most lines the field grows to.
  public static let maxLines = 5

  /// The height the notes and notices take, scrolling within it.
  public let noticesHeight: Double
  /// Whether the queued messages are listed; where they are not, a line counts them.
  public let showsQueue: Bool
  /// The height the queue list takes, scrolling within it, while it shows.
  public let queueHeight: Double
  /// The most lines the field grows to.
  public let fieldLines: Int

  /// - Parameters:
  ///   - available: the height of the view the composer is in; infinite where nothing bounds it.
  ///   - fixed: the composer's height without its field, its queue and its notices.
  ///   - line: a line of the field's text.
  ///   - oneLine: the field's height with one line.
  ///   - queue: the height the queue list takes whole, at most the most it grows to; zero with nothing queued.
  ///   - row: the least height that shows a whole row of the queue list.
  ///   - countLine: the height of the line that counts the queued messages in the list's place.
  ///   - notices: the notes' and notices' whole height, zero with none.
  ///   - above: what the view above shows at its foot beyond its row (an interrupted session's card), which it keeps
  ///     in place of the row where taller; zero with none.
  public init(
    available: Double, fixed: Double, line: Double, oneLine: Double, queue: Double, row: Double, countLine: Double,
    notices: Double, above: Double = 0
  ) {
    guard available.isFinite else {
      noticesHeight = notices
      showsQueue = queue > 0
      queueHeight = queue
      fieldLines = Self.maxLines
      return
    }
    // The count line is part of the composer's least while anything is queued; the list takes its place.
    let counted = queue > 0 ? countLine : 0
    let room = available - max(Self.strip, above + Self.barOverlap) - fixed - oneLine - counted
    // A notice is shown whatever the room, at least a line of it: it says what went wrong.
    noticesHeight = min(notices, max(room / 2, line))
    var left = room - noticesHeight
    showsQueue = queue > 0 && left + counted >= row
    if showsQueue {
      queueHeight = min(queue, left + counted)
      left += counted - queueHeight
    } else {
      queueHeight = 0
    }
    fieldLines = max(1, min(Self.maxLines, 1 + Int(max(0, left) / line)))
  }

  /// The composer's least height: its fixed parts, a one-line field, the count line while anything is queued, and a
  /// line of the notes and notices while any show. It follows none of what the budget shares out.
  public static func least(
    fixed: Double, oneLine: Double, line: Double, queued: Bool, countLine: Double, notices: Bool
  ) -> Double {
    fixed + oneLine + (queued ? countLine : 0) + (notices ? line : 0)
  }

  /// How an interrupted session's card shows at the foot of the view above the composer.
  public enum CardForm: Equatable, Sendable {
    /// Its sentence over its button.
    case full
    /// Its sentence and its button on one row.
    case compact
    /// Not shown: the view holds no form of it beside the composer at its least while the composer's field has the
    /// keyboard (a phone on its side). It comes back as the keyboard is lowered.
    case hidden
  }

  /// The card's form in a view of height `available` above whose composer at its `least` it fits, below the floating
  /// top bar: the full one where it fits, else the compact one, else none while the composer's field has the
  /// `keyboard`, whose lowering brings the card back; without it nothing would, so the compact one stays, over the
  /// view's row. Its heights are the forms' own, as last measured, never the room left to it, so the choice
  /// does not follow from itself.
  public static func cardForm(
    available: Double, least: Double, full: Double, compact: Double, keyboard: Bool
  ) -> CardForm {
    guard available.isFinite else { return .full }
    let room = available - least - barOverlap
    if room >= full { return .full }
    if room >= compact || !keyboard { return .compact }
    return .hidden
  }

  /// The height the budget leaves the card: its height as last `measured` while it is `shown` and drawn, and nothing
  /// for a card that is gone (its session resumed) or collapsed, whose last height would keep the composer leaving room
  /// for a card not drawn.
  public static func cardHeight(shown: Bool, form: CardForm, measured: Double) -> Double {
    shown && form != .hidden ? measured : 0
  }
}
