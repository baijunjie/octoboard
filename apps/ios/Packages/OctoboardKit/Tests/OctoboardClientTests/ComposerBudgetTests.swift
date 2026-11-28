import Testing

@testable import OctoboardClient

/// The composer's height shared out within its view: the view above keeps a row, the notices and the queue fit what is
/// left, and the field grows into the rest.
struct ComposerBudgetTests {
  /// A row of the queue list at its least: its 44 pt buttons and their padding.
  private static let row = 56.0
  /// The line counting the queued messages.
  private static let countLine = 18.0

  private func budget(
    available: Double, fixed: Double = 60, queue: Double = 0, notices: Double = 0
  ) -> ComposerBudget {
    ComposerBudget(
      available: available, fixed: fixed, line: 22, oneLine: 38, queue: queue, row: Self.row,
      countLine: Self.countLine, notices: notices)
  }

  /// The height the composer takes as shared out, at the given notices' height and queue.
  private func composer(_ shared: ComposerBudget, queue: Double) -> Double {
    let field = 38 + Double(shared.fieldLines - 1) * 22
    let queued = queue == 0 ? 0 : shared.showsQueue ? shared.queueHeight : Self.countLine
    return 60 + field + queued + shared.noticesHeight
  }

  /// Everything shown, at full size, where nothing bounds the view.
  @Test func anUnboundedViewTakesItAll() {
    let all = budget(available: .infinity, queue: 300, notices: 90)
    #expect(all.fieldLines == ComposerBudget.maxLines)
    #expect(all.showsQueue && all.queueHeight == 300)
    #expect(all.noticesHeight == 90)
  }

  /// A portrait phone's view: five lines, the queue list at its own height.
  @Test func aTallViewGivesTheFieldFiveLines() {
    let tall = budget(available: 700, queue: 120)
    #expect(tall.fieldLines == 5)
    #expect(tall.showsQueue && tall.queueHeight == 120)
  }

  /// A phone on its side with the keyboard up: no row of the queue fits, so it is counted, and the field keeps a line.
  @Test func aShortViewCountsTheQueueAndKeepsALine() {
    let short = budget(available: 146, queue: 120)
    #expect(!short.showsQueue)
    #expect(short.queueHeight == 0)
    #expect(short.fieldLines == 1)
  }

  /// What the composer takes, its field at its lines, the queue listed or counted and the notices at their share,
  /// leaves the view above its strip in any view the composer's least (its fixed parts, a line of the field, the count
  /// line while anything is queued and a line of notices while any show) leaves it in.
  @Test(arguments: [
    (210.0, 0.0, 0.0), (260, 200, 0), (320, 200, 0), (400, 200, 0),
    (170, 200, 0), (171, 200, 0), (200, 200, 0), (240, 200, 0),
    (192, 0, 90), (240, 0, 90), (214, 200, 90), (260, 200, 90), (330, 200, 90), (500, 200, 300),
  ])
  func theViewAboveKeepsARow(available: Double, queue: Double, notices: Double) {
    let shared = budget(available: available, queue: queue, notices: notices)
    #expect(available - composer(shared, queue: queue) >= ComposerBudget.strip - 0.001)
  }

  /// The count line counts in the composer's least: in a view where the count line and nothing more fits beside the
  /// strip, the strip is still kept.
  @Test func theCountLineTakesFromTheFieldNotTheStrip() {
    let tight = budget(available: ComposerBudget.strip + 60 + 38 + Self.countLine, queue: 200)
    #expect(!tight.showsQueue)
    #expect(tight.fieldLines == 1)
    let wider = budget(available: ComposerBudget.strip + 60 + 38 + Self.countLine + 21, queue: 200)
    #expect(wider.fieldLines == 1, "the line the count line takes is not a line of the field")
  }

  /// A queue shows only where a whole row of it fits in what is left and the count line's room, and never more.
  @Test func theQueueTakesWhatIsLeftOnceARowFits() {
    let least = 60 + 38 + ComposerBudget.strip
    let some = budget(available: least + Self.row, queue: 200)
    #expect(some.showsQueue)
    #expect(some.queueHeight == Self.row)
    #expect(some.fieldLines == 1)
    // Room for part of a row only: its buttons would be clipped, so the queue is counted.
    let part = budget(available: least + Self.row - 1, queue: 200)
    #expect(!part.showsQueue)
    #expect(part.queueHeight == 0)
  }

  /// The queue takes only its content where that is less than the most the list grows to, and the field the rest.
  @Test func aShortQueueLeavesTheFieldItsLines() {
    let shared = budget(available: ComposerBudget.strip + 60 + 38 + 60 + 4 * 22, queue: 60)
    #expect(shared.showsQueue && shared.queueHeight == 60)
    #expect(shared.fieldLines == 5)
  }

  /// A notice is shown however short the view, at least a line of it, and at most half of what is left.
  @Test func aNoticeKeepsALineAndAtMostHalfTheRoom() {
    #expect(budget(available: 120, notices: 90).noticesHeight == 22)
    let room = 400.0 - ComposerBudget.strip - 60 - 38
    #expect(budget(available: 400, notices: 500).noticesHeight == room / 2)
    #expect(budget(available: 400, notices: 40).noticesHeight == 40)
    // While anything is queued, the count line is part of the composer's least, and the half is of what is left.
    #expect(budget(available: 400, queue: 200, notices: 500).noticesHeight == (room - Self.countLine) / 2)
  }

  /// The field's lines grow as the view does, a line for each line's height left.
  @Test func theFieldGrowsALineAtATime() {
    let base = ComposerBudget.strip + 60 + 38
    #expect(budget(available: base + 21).fieldLines == 1)
    #expect(budget(available: base + 22).fieldLines == 2)
    // With something queued and listed, its count line's room goes to the list, not the field.
    #expect(budget(available: base + Self.row + 22, queue: Self.row).fieldLines == 2)
    #expect(budget(available: base + 66).fieldLines == 4)
    #expect(budget(available: base + 500).fieldLines == 5)
  }

  /// A card at the foot of the view above takes the strip's place where taller, below the top bar, and the composer
  /// shares out what is left.
  @Test func aCardAboveIsLeftItsHeight() {
    let card = 100.0
    let available = 600.0
    let shared = ComposerBudget(
      available: available, fixed: 60, line: 22, oneLine: 38, queue: 200, row: 56, countLine: 18, notices: 0,
      above: card)
    #expect(available - composer(shared, queue: 200) >= card + ComposerBudget.barOverlap - 0.001)
    // A card shorter than a row leaves the strip as it is.
    let small = ComposerBudget(
      available: available, fixed: 60, line: 22, oneLine: 38, queue: 200, row: 56, countLine: 18, notices: 0,
      above: 20)
    #expect(small == budget(available: available, queue: 200))
  }

  /// The composer's least: its fixed parts and a line of the field, the count line while anything is queued, and a
  /// line of notices while any show.
  @Test func theLeastCountsWhatTheComposerAlwaysShows() {
    #expect(ComposerBudget.least(fixed: 60, oneLine: 38, line: 22, queued: false, countLine: 18, notices: false) == 98)
    #expect(ComposerBudget.least(fixed: 60, oneLine: 38, line: 22, queued: true, countLine: 18, notices: true) == 138)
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
    // The iPhone 17 Pro on its side with the keyboard up leaves the message view 116 points.
    #expect(form(116) == .hidden)
    #expect(form(.infinity) == .full)
    // Without the keyboard nothing would bring a hidden card back (the largest text sizes on a phone on its side): the
    // compact one stays, over the view's row.
    #expect(form(116, keyboard: false) == .compact)
    #expect(form(least + ComposerBudget.barOverlap + 150, keyboard: false) == .full)
  }

  /// In a short view with the queue counted, the field keeps a line or two: what is left past the composer's least
  /// grows it a line for each line's height.
  @Test func aShortViewWithTheQueueCountedKeepsALineOrTwo() {
    let least = ComposerBudget.strip + 60 + 38 + Self.countLine
    #expect(budget(available: least + 21, queue: 200).fieldLines == 1)
    #expect(budget(available: least + 30, queue: 200).fieldLines == 2)
    #expect(!budget(available: least + 30, queue: 200).showsQueue)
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
