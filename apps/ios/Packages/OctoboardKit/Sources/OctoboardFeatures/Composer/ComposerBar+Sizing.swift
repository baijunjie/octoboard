import OctoboardClient
import SwiftUI

/// The composer's sizing: its parts as measured, how its buttons are arranged, and how its height is shared out within
/// its view (`ComposerBudget`). No input to the budget may follow what the budget sizes, or the main thread loops: each
/// part is measured on its own, and the arrangement is chosen from widths that neither arrangement changes.
extension ComposerBar {
  /// The heights of the composer's parts. The fixed ones are measured on their own, never as the composer's height less
  /// the parts the budget sizes: those are measured one after another, and a difference taken between two of them as one
  /// changed and before the other did swapped the queue list and its count line back and forth without end.
  ///
  /// None of them may follow the lines the field grows to: the buttons beside the field are measured on their own, not
  /// as the row's height less the field's.
  struct Sizes: Equatable {
    /// The attach control and the action buttons beside the field.
    var attach: CGFloat = 0
    var actions: CGFloat = 0
    /// The composer's width, which does not follow how its buttons are arranged.
    var width: CGFloat = 0
    /// The row of buttons under the field, and Cancel and Save under it, where the buttons are stacked.
    var under: CGFloat = 0
    var editButtons: CGFloat = 0
    var editLabel: CGFloat = 0
    /// The notes' and notices' whole height, before they scroll; nil until first measured.
    var noticesContent: CGFloat?
    /// The queue list's content, before it scrolls; nil while the list is not shown.
    var queueContent: CGFloat?
    /// The first row of the queue list, as last shown; kept while the list is counted instead, as what it takes to
    /// show it again.
    var queueRow: CGFloat?
  }

  /// The field's padding above and below its text: what makes a one-line field as tall as the 44 pt buttons beside
  /// it, and at least 8. The row aligns them by their bottoms, so its last line stays level with their icons however
  /// many lines it shows.
  var fieldPadding: CGFloat { max(8, (touchTargetSide - lineHeight) / 2) }

  /// The field's height with one line of text.
  var oneLine: CGFloat { lineHeight + 2 * fieldPadding }

  /// The composer's height without its field, queue and notices: its padding, the gaps between its parts, the edit
  /// label, and what the buttons take beyond a one-line field: the rows under it where they are
  /// stacked, else how much taller than it the buttons beside it are.
  var fixedHeight: CGFloat {
    let parts = [queued, noticesShown, composer.editing != nil, true]
    let gaps = CGFloat(parts.filter { $0 }.count - 1) * 6
    let buttons =
      stacked
      ? 6 + sizes.under + (composer.editing != nil ? 6 + sizes.editButtons : 0)
      : max(0, max(sizes.attach, sizes.actions) - oneLine)
    return 16 + gaps + sizes.editLabel + buttons
  }

  /// How the composer's height is shared out within `availableHeight`, from its parts as last measured.
  var budget: ComposerBudget {
    ComposerBudget(
      available: availableHeight, fixed: fixedHeight,
      line: lineHeight, oneLine: oneLine,
      // Its content up to the most the list grows to, not the list's own height: a list told its share from its own
      // height fed back on itself. Its content follows only its width.
      queue: queued ? min(queueHeight, sizes.queueContent ?? queueHeight) : 0,
      row: sizes.queueRow ?? queueRowHeight,
      countLine: lineHeight, notices: noticesShown ? sizes.noticesContent ?? .infinity : 0, above: aboveHeight)
  }

  /// The composer's least height, from its parts as last measured.
  var least: CGFloat {
    ComposerBudget.least(
      fixed: fixedHeight, oneLine: oneLine, line: lineHeight, queued: queued, countLine: lineHeight,
      notices: noticesShown)
  }

  /// Whether the buttons take a row of their own under the field: at the larger text sizes, where a row of up to four
  /// buttons beside the field would leave it no width on a narrow phone; wherever the buttons beside it would leave
  /// the field less than `minFieldWidth` (a phone upright with Hide keyboard, Stop or both shown); and while a queued
  /// message is edited, whose Cancel and Save are words on a row of their own. What it compares follows neither
  /// arrangement: the composer's width, and the buttons counted at a 44 pt target each with their gaps, not measured
  /// (the system's paste button gave a width that changed with the arrangement).
  var stacked: Bool {
    if dynamicTypeSize >= .xxLarge || composer.editing != nil { return true }
    guard sizes.width > 0 else { return false }
    let attach = capabilities.canAttachImages ? 2 : capabilities.canAttachFiles ? 1 : 0
    let shown = [focused, client.store.statuses.shown(session) == .working, capabilities.queueOffered, true]
    let actions = shown.filter { $0 }.count
    let gaps = max(0, attach - 1) * 4 + (actions - 1) * 8 + (attach > 0 ? 16 : 8)
    let beside = CGFloat((attach + actions) * 44 + gaps)
    return sizes.width - 20 - beside < minFieldWidth
  }
}
