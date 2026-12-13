import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

/// What the processes panel keeps of a failed reading for its Error details.
@MainActor
@Suite struct ProcessesModelTests {
  @Test func theProcessesPanelKeepsWhyItsFirstReadingFailedButNotWhyALaterOneDid() async {
    let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: ErrorCenter())
    let model = ProcessesModel()
    await model.read(client: client, project: nil, session: nil)
    #expect(model.phase == .failed)
    #expect(model.failure != nil)
    #expect(!model.refreshFailed)
    // A later reading that fails keeps the list and says it may be out of date, with no failure of its own.
    model.phase = .loaded
    model.failure = nil
    await model.read(client: client, project: nil, session: nil)
    #expect(model.phase == .loaded)
    #expect(model.refreshFailed)
    #expect(model.failure == nil)
  }
}
