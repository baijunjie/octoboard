import Testing

@testable import OctoboardClient

@Suite struct HeldSelectionTests {
  @Test func aTapShowsItsPlace() {
    var held = HeldSelection<String>()
    held.tap("Mon")
    #expect(held.place == "Mon")
  }

  @Test func aSecondTapOnThePlaceShownPutsItAwayAndAThirdShowsItAgain() {
    var held = HeldSelection(place: "Mon")
    held.tap("Mon")
    #expect(held.place == nil)
    held.tap("Mon")
    #expect(held.place == "Mon")
  }

  @Test func aTapElsewhereMovesIt() {
    var held = HeldSelection(place: "Mon")
    held.tap("Tue")
    #expect(held.place == "Tue")
  }
}
