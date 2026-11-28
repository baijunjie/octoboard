import Testing

@testable import OctoboardClient

@Suite struct HeldSelectionTests {
  @Test func aTapsPlaceStaysAfterTheFingerLifts() {
    var held = HeldSelection<String>()
    held.report("Mon")
    held.report(nil)
    #expect(held.place == "Mon")
  }

  @Test func aSecondTapOnThePlaceShownPutsItAway() {
    var held = HeldSelection(place: "Mon")
    held.report("Mon")
    #expect(held.place == "Mon")
    held.report(nil)
    #expect(held.place == nil)
  }

  @Test func aTapElsewhereMovesIt() {
    var held = HeldSelection(place: "Mon")
    held.report("Tue")
    held.report(nil)
    #expect(held.place == "Tue")
  }

  @Test func aDragThatLeavesThePlaceShownKeepsWhereItEnds() {
    var held = HeldSelection(place: "Mon")
    held.report("Mon")
    held.report("Tue")
    held.report("Mon")
    held.report(nil)
    #expect(held.place == "Mon")
  }

  @Test func aLiftWithNoTouchChangesNothing() {
    var held = HeldSelection(place: 2)
    held.lift()
    #expect(held.place == 2)
  }
}
