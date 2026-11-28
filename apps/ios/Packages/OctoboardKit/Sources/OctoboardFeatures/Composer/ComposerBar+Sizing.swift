import OctoboardClient
import SwiftUI

/// The height budget uses independent measurements so growing the field cannot change its own allowance.
extension ComposerBar {
  struct Sizes: Equatable {
    /// The composer's width, used to detect a landscape phone.
    var width: CGFloat = 0
    var editLabel: CGFloat = 0
    /// The notes' and notices' whole height, before they scroll; nil until first measured.
    var noticesContent: CGFloat?
  }

  /// In landscape, put notices between the toolbar buttons to keep both rows in reach.
  var tight: Bool {
    let rows = [noticesShown, composer.editing != nil].filter { $0 }.count
    let minimum =
      ComposerBudget.strip + oneLine + touchTargetSide + 2 * Self.outerInset
      + ComposerCardLayout.bottomInset + CGFloat(rows) * (lineHeight + 6)
    return sizes.width >= 500 && availableHeight < minimum
  }

  private static let outerInset: CGFloat = 7
  var cardInset: CGFloat { tight ? 0 : ComposerCardLayout.bottomInset }
  var verticalPadding: CGFloat { tight ? 0 : Self.outerInset }

  /// The field's height with one line of text.
  var oneLine: CGFloat { ComposerCardLayout.oneLine(lineHeight) }

  /// Padding, gaps, the edit label and the toolbar below the field.
  var fixedHeight: CGFloat {
    if tight { return touchTargetSide }
    let gaps = CGFloat([noticesShown, composer.editing != nil].filter { $0 }.count) * 6
    return 2 * verticalPadding + gaps + sizes.editLabel + cardInset + touchTargetSide
  }

  /// How the composer's height is shared out within `availableHeight`, from its parts as last measured.
  var budget: ComposerBudget {
    ComposerBudget(
      available: availableHeight, fixed: fixedHeight,
      line: lineHeight, oneLine: oneLine,
      notices: noticesShown && !tight ? sizes.noticesContent ?? .infinity : 0, above: aboveHeight
    )
  }

  /// The composer's least height, from its parts as last measured.
  var least: CGFloat {
    ComposerBudget.least(
      fixed: fixedHeight, oneLine: oneLine, line: lineHeight,
      notices: noticesShown && !tight)
  }
}

enum ComposerCardLayout {
  static let bottomInset: CGFloat = 2

  static func fieldPadding(_ lineHeight: CGFloat) -> CGFloat {
    max(8, (touchTargetSide - lineHeight) / 2)
  }

  static func oneLine(_ lineHeight: CGFloat) -> CGFloat {
    lineHeight + 2 * fieldPadding(lineHeight)
  }
}
