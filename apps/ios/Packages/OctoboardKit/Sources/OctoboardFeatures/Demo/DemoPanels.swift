#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// The demo daemon's answers to what the panels ask: each panel's demo answers its own requests in a file of its own
  /// (`DemoProcesses`, `DemoReport`, `DemoTerminals`), returning whether it answered. A request no demo
  /// answers is left to the device's other demo answers.
  enum DemoPanels {
    @discardableResult
    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      DemoProcesses.answer(request, on: connection) || DemoReport.answer(request, on: connection)
        || DemoTerminals.answer(request, on: connection)
    }
  }
#endif
