#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// The demo laptop's data for Settings, the quota panel and the processes overview, each area in its own file.
  enum DemoSettingsData {
    static func deliver(on connection: ScriptedConnection) {
      // `-demoWaitAfter <seconds>`: a session starts waiting for the user that long after connecting, which raises
      // the raised hand's notification.
      let delay = UserDefaults.standard.integer(forKey: "demoWaitAfter")
      if delay > 0 {
        Task {
          try? await Task.sleep(for: .seconds(delay))
          connection.deliver(
            ProtocolFixtures.sessionUpserted(
              ProtocolFixtures.session(
                id: "s-site", console: "c-octo", project: "p-website", title: "Update the features page",
                status: "waiting_user")))
        }
      }
      DemoAccounts.deliver(on: connection)
      DemoActivity.deliver(on: connection)
      DemoDaemonSettings.deliver(on: connection)
    }

    /// Answers a request of one of the areas; a request none of them answers is acknowledged.
    static func reply(_ request: ControlInput.Request, on connection: ScriptedConnection) {
      if DemoAccounts.reply(request, on: connection) { return }
      if DemoActivity.reply(request, on: connection) { return }
      if DemoDaemonSettings.reply(request, on: connection) { return }
      connection.deliver(ProtocolFixtures.ack(id: request.id))
    }
  }
#endif
