import Testing

@testable import OctoboardClient

struct ComposerBudgetTests {
  private func budget(available: Double, fixed: Double = 60, notices: Double = 0) -> ComposerBudget {
    ComposerBudget(available: available, fixed: fixed, line: 22, oneLine: 38, notices: notices)
  }

  @Test func anUnboundedViewTakesItAll() {
    let all = budget(available: .infinity, notices: 90)
    #expect(all.fieldLines == ComposerBudget.maxLines)
    #expect(all.noticesHeight == 90)
  }

  @Test(arguments: [0.0, 44.0])
  func theViewAboveKeepsARow(banner: Double) {
    let fixed = 60 + banner
    let least = ComposerBudget.least(fixed: fixed, oneLine: 38, line: 22, notices: true)
    for extra in 0...300 {
      let available = ComposerBudget.strip + least + Double(extra)
      let shared = budget(available: available, fixed: fixed, notices: 90)
      let height = fixed + 38 + Double(shared.fieldLines - 1) * 22 + shared.noticesHeight
      #expect(available - height >= ComposerBudget.strip)
    }
  }

  /// A notice is shown however short the view, at least a line of it, and at most half of what is left.
  @Test func aNoticeKeepsALineAndAtMostHalfTheRoom() {
    #expect(budget(available: 120, notices: 90).noticesHeight == 22)
    let room = 400.0 - ComposerBudget.strip - 60 - 38
    #expect(budget(available: 400, notices: 500).noticesHeight == room / 2)
    #expect(budget(available: 400, notices: 40).noticesHeight == 40)
  }

  /// The field's lines grow as the view does, a line for each line's height left.
  @Test func theFieldGrowsALineAtATime() {
    let base = ComposerBudget.strip + 60 + 38
    #expect(budget(available: base + 21).fieldLines == 1)
    #expect(budget(available: base + 22).fieldLines == 2)
    #expect(budget(available: base + 66).fieldLines == 4)
    #expect(budget(available: base + 500).fieldLines == 5)
  }

  /// A card at the foot of the view above takes the strip's place where taller, below the top bar, and the composer
  /// shares out what is left.
  @Test func aCardAboveIsLeftItsHeight() {
    let card = 100.0
    let available = 600.0
    let shared = ComposerBudget(
      available: available, fixed: 60, line: 22, oneLine: 38, notices: 0,
      above: card)
    #expect(available - (60 + 38 + Double(shared.fieldLines - 1) * 22) >= card + ComposerBudget.barOverlap - 0.001)
    // A card shorter than a row leaves the strip as it is.
    let small = ComposerBudget(
      available: available, fixed: 60, line: 22, oneLine: 38, notices: 0,
      above: 20)
    #expect(small == budget(available: available))
  }

  /// The card takes its full form where it fits above the composer at its least, below the top bar, else its compact
  /// form, else none (a phone on its side with the keyboard up).
  @Test func theCardTakesTheFormThatFits() {
    let least = 94.0
    func form(_ available: Double, keyboard: Bool = true) -> ComposerBudget.CardForm {
      ComposerBudget.cardForm(available: available, least: least, full: 150, compact: 64, keyboard: keyboard)
    }
    #expect(form(least + ComposerBudget.barOverlap + 150) == .full)
    #expect(form(least + ComposerBudget.barOverlap + 149) == .compact)
    #expect(form(least + ComposerBudget.barOverlap + 64) == .compact)
    #expect(form(least + ComposerBudget.barOverlap + 63) == .hidden)
    // The iPhone 17 Pro on its side with the keyboard up leaves the terminal and composer 116 points.
    #expect(form(116) == .hidden)
    #expect(form(.infinity) == .full)
    // Without the keyboard nothing would bring a hidden card back (the largest text sizes on a phone on its side): the
    // compact one stays, over the view's row.
    #expect(form(116, keyboard: false) == .compact)
    #expect(form(least + ComposerBudget.barOverlap + 150, keyboard: false) == .full)
  }

  /// The budget leaves a card its height only while it is there and drawn: a card gone with its session resumed, or
  /// collapsed for the keyboard, leaves the composer its room whatever it last measured.
  @Test func aCardGoneOrCollapsedLeavesNoRoom() {
    #expect(ComposerBudget.cardHeight(shown: true, form: .full, measured: 150) == 150)
    #expect(ComposerBudget.cardHeight(shown: true, form: .compact, measured: 64) == 64)
    #expect(ComposerBudget.cardHeight(shown: false, form: .full, measured: 150) == 0)
    #expect(ComposerBudget.cardHeight(shown: true, form: .hidden, measured: 150) == 0)
  }
}
