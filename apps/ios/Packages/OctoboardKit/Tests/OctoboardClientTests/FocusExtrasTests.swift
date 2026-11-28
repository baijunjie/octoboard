import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func session(_ fields: F.Fields) throws -> ControlOutput.Session {
  try JSONDecoder().decode(ControlOutput.Session.self, from: Data(F.frame(fields).utf8))
}

@Suite struct FocusExtrasColourTests {
  @Test func thePaletteIsTheSixteenColoursInTheirOrder() {
    #expect(
      ConsoleSessionPalette.colours.map(\.rawValue) == [
        "red", "orange", "amber", "yellow", "lime", "green", "teal", "cyan", "sky", "blue", "indigo", "violet",
        "fuchsia", "pink", "brown", "gray",
      ])
  }

  @Test func onlyALiveConsoleSessionOffersColour() throws {
    #expect(ConsoleSessionPalette.offersColour(try session(F.session(id: "cs", console: "c1", title: ""))))
    #expect(
      !ConsoleSessionPalette.offersColour(
        try session(F.session(id: "cs", console: "c1", title: "", status: "archived"))))
    #expect(
      !ConsoleSessionPalette.offersColour(try session(F.session(id: "s", console: "c1", project: "p", title: ""))))
  }

  @Test func choosingAColourSendsItTitledAsTheDesktopTitlesItsRefusal() throws {
    let console = try session(F.session(id: "cs", console: "c1", title: ""))
    let request = try #require(ConsoleSessionPalette.set(.teal, on: console))
    #expect(request.body == .setSessionColour(.init(session: "cs", colour: .teal)))
    #expect(request.failureTitleKey == "sidebar.session.colourFailedTitle")
  }

  @Test func aColourThisBuildDoesNotKnowIsNeverSent() throws {
    let console = try session(F.session(id: "cs", console: "c1", title: ""))
    #expect(ConsoleSessionPalette.set(.unrecognized("mauve"), on: console) == nil)
  }
}

@Suite struct FocusExtrasCyclingTests {
  private let ids = ["a", "b", "c"]

  @Test func nextAndPreviousGoRoundFromEitherEnd() {
    #expect(SwitchStripCycling.target(from: "a", in: ids, step: .next) == "b")
    #expect(SwitchStripCycling.target(from: "c", in: ids, step: .next) == "a")
    #expect(SwitchStripCycling.target(from: "b", in: ids, step: .previous) == "a")
    #expect(SwitchStripCycling.target(from: "a", in: ids, step: .previous) == "c")
  }

  @Test func aStripOfOneChipHasNowhereToGo() {
    #expect(SwitchStripCycling.target(from: "a", in: ["a"], step: .next) == nil)
    #expect(SwitchStripCycling.target(from: "a", in: [], step: .previous) == nil)
  }

  @Test func aSessionOutsideTheStripStartsFromAnEnd() {
    #expect(SwitchStripCycling.target(from: "x", in: ids, step: .next) == "a")
    #expect(SwitchStripCycling.target(from: "x", in: ids, step: .previous) == "c")
  }
}
