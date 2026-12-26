import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

private func session(_ fields: F.Fields) throws -> ControlOutput.Session {
  try JSONDecoder().decode(ControlOutput.Session.self, from: Data(F.frame(fields).utf8))
}

@Suite struct HubSessionPaletteTests {
  @Test func thePaletteIsTheSixteenColoursInTheirOrder() {
    #expect(
      HubSessionPalette.colours.map(\.rawValue) == [
        "red", "orange", "amber", "yellow", "lime", "green", "teal", "cyan", "sky", "blue", "indigo", "violet",
        "fuchsia", "pink", "brown", "gray",
      ])
  }

  @Test func onlyALiveHubSessionOffersColour() throws {
    #expect(HubSessionPalette.offersColour(try session(F.session(id: "cs", workspace: "c1", title: ""))))
    #expect(
      !HubSessionPalette.offersColour(
        try session(F.session(id: "cs", workspace: "c1", title: "", status: "archived"))))
    #expect(
      !HubSessionPalette.offersColour(try session(F.session(id: "s", workspace: "c1", project: "p", title: ""))))
  }

  @Test func choosingAColourSendsItTitledAsTheDesktopTitlesItsRefusal() throws {
    let workspace = try session(F.session(id: "cs", workspace: "c1", title: ""))
    let request = try #require(HubSessionPalette.set(.teal, on: workspace))
    #expect(request.body == .setSessionColour(.init(session: "cs", colour: .teal)))
    #expect(request.failureTitleKey == "sidebar.session.colourFailedTitle")
  }

  @MainActor
  @Test func aColourUpsertUpdatesTheWorkspaceRowAndItsDirectlyBoundRows() throws {
    let store = DeviceStore()
    let workspace = F.session(id: "cs", workspace: "c1", title: "Workspace", ["colour": "blue"])
    let bound = F.session(id: "bound", workspace: "c1", project: "p", title: "Bound", ["bound_to": "cs"])
    let child = F.session(id: "child", workspace: "c1", project: "p", title: "Child", ["bound_to": "bound"])
    let independent = F.session(id: "solo", workspace: "c1", project: "p", title: "Independent")

    let snapshot = F.snapshot(sessions: [workspace, bound, child, independent])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    func colour(_ id: String) throws -> ControlOutput.HubSessionColour? {
      let session = try #require(store.sessions[id])
      return HubSessionPalette.rowColour(session, owner: session.boundTo.flatMap { store.sessions[$0] })
    }

    #expect(try colour("cs") == .blue)
    #expect(try colour("bound") == .blue)
    var changed = workspace
    changed["colour"] = "teal"
    let upsert = F.sessionUpserted(changed)
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(upsert.utf8)))
    #expect(try colour("cs") == .teal)
    #expect(try colour("bound") == .teal)
    #expect(try colour("child") == nil)
    #expect(try colour("solo") == nil)
  }

  @Test func aColourThisBuildDoesNotKnowIsNeverSent() throws {
    let workspace = try session(F.session(id: "cs", workspace: "c1", title: ""))
    #expect(HubSessionPalette.set(.unrecognized("mauve"), on: workspace) == nil)
  }
}
