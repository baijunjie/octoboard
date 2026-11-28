import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func session(_ fields: F.Fields) throws -> ControlOutput.Session {
  try JSONDecoder().decode(ControlOutput.Session.self, from: Data(F.frame(fields).utf8))
}

@Suite struct ConsoleSessionPaletteTests {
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

  @MainActor
  @Test func aColourUpsertUpdatesTheConsoleRowAndItsDirectlyBoundRows() throws {
    let store = DeviceStore()
    let console = F.session(id: "cs", console: "c1", title: "Console", ["colour": "blue"])
    let bound = F.session(id: "bound", console: "c1", project: "p", title: "Bound", ["bound_to": "cs"])
    let child = F.session(id: "child", console: "c1", project: "p", title: "Child", ["bound_to": "bound"])
    let independent = F.session(id: "solo", console: "c1", project: "p", title: "Independent")

    let snapshot = F.snapshot(sessions: [console, bound, child, independent])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    func colour(_ id: String) throws -> ControlOutput.ConsoleSessionColour? {
      let session = try #require(store.sessions[id])
      return ConsoleSessionPalette.rowColour(session, owner: session.boundTo.flatMap { store.sessions[$0] })
    }

    #expect(try colour("cs") == .blue)
    #expect(try colour("bound") == .blue)
    var changed = console
    changed["colour"] = "teal"
    let upsert = F.sessionUpserted(changed)
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(upsert.utf8)))
    #expect(try colour("cs") == .teal)
    #expect(try colour("bound") == .teal)
    #expect(try colour("child") == nil)
    #expect(try colour("solo") == nil)
  }

  @Test func aColourThisBuildDoesNotKnowIsNeverSent() throws {
    let console = try session(F.session(id: "cs", console: "c1", title: ""))
    #expect(ConsoleSessionPalette.set(.unrecognized("mauve"), on: console) == nil)
  }
}
