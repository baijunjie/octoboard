/// The fixed controls include the queue button. Reserve one field line and a strip above the composer,
/// then share the remaining height between scrolling notices and additional lines of text.
public struct ComposerBudget: Equatable, Sendable {
  /// How much of the top of the view the floating top bar covers.
  public static let barOverlap = 10.0
  /// The least the view above keeps: a row, below the floating top bar.
  public static let strip = 44 + barOverlap
  /// The most lines the field grows to.
  public static let maxLines = 5

  /// The height the notes and notices take, scrolling within it.
  public let noticesHeight: Double
  /// The most lines the field grows to.
  public let fieldLines: Int

  /// - Parameters:
  ///   - available: the height of the view the composer is in; infinite where nothing bounds it.
  ///   - fixed: the composer's height without its field and its notices.
  ///   - line: a line of the field's text.
  ///   - oneLine: the field's height with one line.
  ///   - notices: the notes' and notices' whole height, zero with none.
  ///   - above: what the view above shows at its foot beyond its row (an interrupted session's card), which it keeps
  ///     in place of the row where taller; zero with none.
  public init(
    available: Double, fixed: Double, line: Double, oneLine: Double,
    notices: Double, above: Double = 0
  ) {
    guard available.isFinite else {
      noticesHeight = notices
      fieldLines = Self.maxLines
      return
    }
    let room = available - max(Self.strip, above + Self.barOverlap) - fixed - oneLine
    // A notice is shown whatever the room, at least a line of it: it says what went wrong.
    noticesHeight = min(notices, max(room / 2, line))
    let left = room - noticesHeight
    fieldLines = max(1, min(Self.maxLines, 1 + Int(max(0, left) / line)))
  }

  public static func least(fixed: Double, oneLine: Double, line: Double, notices: Bool) -> Double {
    fixed + oneLine + (notices ? line : 0)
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
