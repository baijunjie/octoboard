import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

/// What a pane keeps of a failure for its Error details, and where an unexpected failure is reported.
@MainActor
@Suite struct FailureDetailsTests {
  private let english = Localizer(daemonLanguage: "en")

  @Test func theProcessesPanelKeepsWhyItsFirstReadingFailedButNotWhyALaterOneDid() async {
    let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: ErrorCenter())
    let model = ProcessesModel()
    await model.read(client: client, project: nil, session: nil)
    #expect(model.phase == .failed)
    let first = model.failure
    #expect(first != nil)
    #expect(!model.refreshFailed)
    // A later reading that fails keeps the list and says it may be out of date, with no failure of its own.
    model.phase = .loaded
    model.failure = nil
    await model.read(client: client, project: nil, session: nil)
    #expect(model.phase == .loaded)
    #expect(model.refreshFailed)
    #expect(model.failure == nil)
  }

  @Test func onlyAWebLinkWithAHostIsOpenedForAReport() {
    let unexpected = DaemonError(code: "a_future_code", message: "Newer words.")
    #expect(Localizer.reportLink("https://example.com/issues/new") != nil)
    #expect(Localizer.reportLink("http://example.com") != nil)
    for address in ["https://", "http:///issues", "example.com/issues", "mailto:someone@example.com", ""] {
      #expect(Localizer.reportLink(address) == nil, "\(address)")
      #expect(english.issueReportURL(unexpected, issueURL: address) == nil, "\(address)")
    }
    // An alert of several failures offers the report where one of them is unexpected.
    let worded = DaemonError(code: "file_not_found", message: "gone")
    #expect(english.issueReportURL([worded], issueURL: "https://example.com") == nil)
    #expect(english.issueReportURL([worded, unexpected], issueURL: "https://example.com") != nil)
  }
}
