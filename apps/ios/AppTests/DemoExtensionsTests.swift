import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

#if DEBUG
  /// The demo laptop's extension library answers the Connectors tab's requests as the daemon does
  /// (`docs/product/skills-and-plugins-settings.md`): a connection test is broadcast with the library and answered with
  /// `connector_tested`, a plugin server's save from the revision held moves it on and one from an earlier revision is
  /// refused with `plugin_server_changed`, and a switch, a sign-out or a cancel naming a plugin's server changes only
  /// that server; Import's tests (`DemoImportTests.swift`) are of the suite too. The demo's library is process-wide, so
  /// the suite runs one test at a time and each starts it again.
  @MainActor
  @Suite(.serialized, .timeLimit(.minutes(1))) struct DemoExtensionsTests {
    /// What the daemon sent back for one request: the last library it broadcast on the way, then its reply.
    fileprivate struct Answer {
      var library: [ControlOutput.ExtensionPackage]?
      var ended: ControlOutput.Event.ConnectorSignInEnded?
      var reply: ControlOutput.Event
    }

    private func start() -> DemoWire {
      DemoExtensions.reset()
      return DemoWire()
    }

    private func plugin(_ answer: Answer) -> ControlOutput.ExtensionPackage? {
      answer.library?.first { $0.id == "x-swift" }
    }

    private func server(_ answer: Answer, _ name: String) -> ControlOutput.PluginServer? {
      plugin(answer)?.pluginServers?.first { $0.name == name }
    }

    @Test func theListingCarriesThePluginsServersAndWhatTheConnectorsTabShows() async throws {
      let wire = start()
      defer { wire.stop() }
      let answer = await wire.ask(.listExtensions)
      guard case .extensionList(let list) = answer.reply else {
        Issue.record("no listing")
        return
      }
      let rows = PluginServerWords.rows(list.extensions, query: "")
      #expect(rows.map(\.server.name) == ["swift-docs", "swift-forums"])
      #expect(rows[0].server.missingVariables == ["DOCS_TOKEN"])
      #expect(rows[1].server.signIn?.expiry == .addressChanged)
      #expect(rows[1].server.overriddenBy?.isEmpty == false)
      let github = try #require(list.extensions.first { $0.id == "x-github" })
      #expect(LibraryServer(connector: github).status == .overridden)
    }

    @Test func aTestIsBroadcastAndAnsweredWithWhatItFound() async throws {
      let wire = start()
      defer { wire.stop() }
      let answer = await wire.ask(.testConnector(.init(extension: "x-swift", server: "swift-docs")))
      guard case .connectorTested(let tested) = answer.reply else {
        Issue.record("no test result")
        return
      }
      #expect(tested.server == "swift-docs" && tested.connection.result == .leftOut)
      #expect(server(answer, "swift-docs")?.connection?.reason == .variableNotSet)
    }

    @Test func aSaveFromTheRevisionHeldMovesTheServerOnAndOneFromAnEarlierIsRefused() async throws {
      let wire = start()
      defer { wire.stop() }
      let save = ControlInput.RequestBody.UpdatePluginServer(
        extension: "x-swift", server: "swift-docs",
        variables: .value(["DOCS_TOKEN": .plain(.init(text: "t"))]), env: .value([:]), baseRevision: 0)
      let saved = await wire.ask(.updatePluginServer(save))
      guard case .ack = saved.reply else {
        Issue.record("not saved")
        return
      }
      let held = try #require(server(saved, "swift-docs"))
      #expect(held.revision == 1 && held.missingVariables == nil && held.env == nil)
      let stale = await wire.ask(.updatePluginServer(save))
      #expect(wire.refusal(stale.reply)?.code == "plugin_server_changed")
      let refusal = try #require(wire.refusal(stale.reply))
      #expect(PluginServerEdit.isChangedElsewhere(.daemon(DaemonError(code: refusal.code, message: refusal.message))))
    }

    @Test func aSwitchASignOutAndACancelNamingAServerChangeOnlyThatServer() async throws {
      let wire = start()
      defer { wire.stop() }
      let off = await wire.ask(
        .setExtensionEnabled(.init(extension: "x-swift", server: "swift-forums", enabled: false)))
      let pkg = try #require(plugin(off))
      #expect(pkg.enabled && pkg.disabledServers == ["swift-forums"])
      let signedOut = await wire.ask(.signOutConnector(.init(extension: "x-swift", server: "swift-forums")))
      #expect(server(signedOut, "swift-forums")?.signIn?.state == .signedOut)
      let cancelled = await wire.ask(.cancelConnectorSignIn(.init(extension: "x-swift", server: "swift-forums")))
      #expect(cancelled.ended?.server == "swift-forums")
    }
  }

  extension DemoWire {
    /// Asks `body` and reads what the demo delivered up to its reply.
    fileprivate func ask(_ body: ControlInput.RequestBody) async -> DemoExtensionsTests.Answer {
      let sent = request(body)
      #expect(DemoExtensions.answer(sent, on: connection))
      var answer = DemoExtensionsTests.Answer(reply: .unrecognized("none"))
      while true {
        let event = await next()
        switch event {
        case .extensionList(let list) where list.id == nil: answer.library = list.extensions
        case .connectorSignInEnded(let ended): answer.ended = ended
        case .extensionList(let list) where list.id == sent.id:
          answer.reply = event
          return answer
        case .ack, .error, .connectorTested, .extensionSourceInspected, .extensionImported, .extensionSkillsImported:
          answer.reply = event
          return answer
        default: break
        }
      }
    }
  }
#endif
