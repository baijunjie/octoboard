#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// The demo daemon's answers to what the panels ask: each panel's demo answers its own requests in a file of its own
  /// (`DemoFiles`, `DemoProcesses`, `DemoReport`, `DemoTerminals`), returning whether it answered. A request no demo
  /// answers is left to the device's other demo answers; a browse request no demo answers is refused.
  enum DemoPanels {
    @discardableResult
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      DemoProcesses.answer(request, on: connection) || DemoReport.answer(request, on: connection)
        || DemoTerminals.answer(request, on: connection)
    }

    static func answer(_ request: ControlInput.BrowseRequest, on connection: ScriptedConnection) {
      if DemoFileRanges.answer(request, on: connection) { return }
      if DemoFiles.answer(request, on: connection) { return }
      connection.deliver(
        ProtocolFixtures.error(id: request.id, code: "unsupported", message: "The demo daemon does not serve this."))
    }
  }
#endif
