import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

/// A failure of work a sheet started is an alert over the sheet while it is up; once it is gone, it is handed up to the
/// first view under it still up that holds failures (the Extensions section, then Settings), and to the app's own error
/// alert once none is, so closing the sheet, or opening another in its place, while the work runs never loses it.
@MainActor
@Suite struct SheetPresenceTests {
  private let error = RequestError.daemon(DaemonError(code: "internal_error", message: "No."))
  private let l = Localizer(daemonLanguage: "en")

  private func client() -> DeviceClient {
    ConnectedDevices().add(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"))
  }

  @Test func aFailureIsSaidInTheSheetWhileItIsUpAndThroughTheClientOnceItIsGone() {
    let client = client()
    let presence = SheetPresence()
    var inSheet: [DialogFailure] = []
    presence.raise(error, title: "Test failed", client: client, l) { inSheet.append($0) }
    #expect(inSheet.map(\.title) == ["Test failed"])
    #expect(!client.isShowingError)

    presence.gone()
    presence.raise(error, title: "Test failed", client: client, l) { inSheet.append($0) }
    #expect(inSheet.count == 1)
    #expect(client.isShowingError)
  }

  @Test func aFailureOfASheetGoneIsHandedToTheFirstViewUnderItStillUp() {
    let client = client()
    let settings = SheetPresence()
    var overSettings: [DialogFailure] = []
    settings.appeared { overSettings.append($0) }
    let section = SheetPresence()
    section.parent = settings
    var overSection: [DialogFailure] = []
    section.appeared { overSection.append($0) }
    let presence = SheetPresence()
    presence.parent = section
    presence.gone()

    presence.raise(error, title: "Update failed", client: client, l) { _ in Issue.record() }
    #expect(overSection.map(\.title) == ["Update failed"])

    // The section left, Settings still open: said over Settings.
    section.gone()
    presence.raise(error, title: "Test failed", client: client, l) { _ in Issue.record() }
    #expect(overSettings.map(\.title) == ["Test failed"])
    #expect(overSection.count == 1)
    #expect(!client.isShowingError)

    // Settings closed too: the app's error alert.
    settings.gone()
    presence.raise(error, title: "Test failed", client: client, l) { _ in Issue.record() }
    #expect(overSettings.count == 1)
    #expect(client.isShowingError)
  }

  @Test func aHeldFailureJoinsTheQueueUnlessACopyOfItWaits() {
    let first = DialogFailure(title: "Could not test the connection", message: "No.")
    let other = DialogFailure(title: "Could not update", message: "No.")
    var queue = DialogFailure.queued(first, in: [])
    queue = DialogFailure.queued(other, in: queue)
    #expect(queue.map(\.title) == ["Could not test the connection", "Could not update"])
    // A copy of one waiting (the same title and content, another id) is not added again.
    queue = DialogFailure.queued(DialogFailure(title: first.title, content: first.content), in: queue)
    #expect(queue.count == 2)
    // The same title with other content is a failure of its own.
    queue = DialogFailure.queued(DialogFailure(title: first.title, message: "Gone."), in: queue)
    #expect(queue.count == 3)
  }

  @Test func aHeldDaemonFailureIsACopyOnlyWithAnEqualError() {
    let title = "Could not test the connection"
    let error = DaemonError(code: "connector_not_found", params: ["id": "a"], message: "No such connector.")
    var queue = DialogFailure.queued(DialogFailure(title: title, error: error), in: [])
    // The same error in a failure of its own (another id) is a copy.
    queue = DialogFailure.queued(DialogFailure(title: title, error: error), in: queue)
    #expect(queue.count == 1)
    // Other parameters, or another code, make another failure.
    let otherParams = DaemonError(code: "connector_not_found", params: ["id": "b"], message: "No such connector.")
    queue = DialogFailure.queued(DialogFailure(title: title, error: otherParams), in: queue)
    #expect(queue.count == 2)
    let otherCode = DaemonError(code: "internal_error", params: ["id": "a"], message: "No such connector.")
    queue = DialogFailure.queued(DialogFailure(title: title, error: otherCode), in: queue)
    #expect(queue.count == 3)
  }
}
