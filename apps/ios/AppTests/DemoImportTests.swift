import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

#if DEBUG
  /// Import against the demo laptop's library, through the app's client as the Import sheet drives it
  /// (`docs/product/skills-and-plugins-settings.md`, "The Import dialog"): a 0.2.1 daemon is asked what a source holds
  /// and imports the skills chosen from it, or a source that is one package at once; a daemon of the generation older
  /// than 0.2.1 is sent the folder in one step. The tests belong to `DemoExtensionsTests`, whose suite runs one test at
  /// a time, since the demo's library is process-wide and each test starts it again.
  extension DemoExtensionsTests {
    /// A client connected to the demo laptop's library, played by a daemon of `version`.
    private func connected(version: String) async -> DeviceClient {
      DemoExtensions.reset()
      let link = ScriptedLink(deviceID: "laptop", version: version) { connection in
        connection.deliver(ProtocolFixtures.snapshot())
        connection.setOnSend { request, connection in
          if request.body == .ping {
            connection.deliver(ProtocolFixtures.ack(id: nil))
          } else {
            _ = DemoExtensions.answer(request, on: connection)
          }
        }
      }
      let client = DeviceClient(
        id: "laptop", name: "Laptop", link: link, errors: ErrorCenter(),
        heartbeat: HeartbeatPolicy(pingInterval: .seconds(3600), silenceTimeout: .seconds(7200)))
      client.start()
      while client.state != .connected { await Task.yield() }
      return client
    }

    private func sent(_ client: DeviceClient) -> [String] {
      (client.link as? ScriptedLink)?.current?.sent.map(\.body.tag).filter { $0 != "ping" } ?? []
    }

    @Test func a021DaemonInspectsTheSourceAndImportsTheSkillsChosen() async throws {
      let client = await connected(version: "0.2.1")
      defer { client.stop() }
      #expect(client.offersSourceInspection)
      let outcome = try await ExtensionImport.importSource("acme/agent-skills", client: client)
      guard case .step(.skills(let listing, let chosen)) = outcome else {
        Issue.record("no list: \(String(describing: outcome))")
        return
      }
      #expect(chosen.isEmpty && listing.marketplace && !listing.truncated)
      #expect(listing.skills.count == 4)
      let packages = try #require(
        await ExtensionImport.importChosen(
          listing, chosen: ["skills/tidy-commits", "skills/changelog"], client: client))
      #expect(packages.map(\.name) == ["changelog", "tidy-commits"])
      #expect(packages.allSatisfy { $0.kind == .skill && $0.origin == .import })
      #expect(sent(client) == ["inspect_extension_source", "import_extension_skills"])
      // All or nothing: a name the library now holds refuses the whole import.
      do {
        _ = try await ExtensionImport.importChosen(
          listing, chosen: ["skills/pr-review", "skills/changelog"], client: client)
        Issue.record("not refused")
      } catch {
        #expect(error.daemonError?.code == "extension_name_taken")
        #expect(error.daemonError?.params["name"] == "changelog")
      }
      #expect(sent(client).last == "import_extension_skills")
    }

    @Test func a021DaemonImportsASourceThatIsOnePackageAtOnce() async throws {
      let client = await connected(version: "0.2.1")
      defer { client.stop() }
      let outcome = try await ExtensionImport.importSource("acme/release-kit", client: client)
      guard case .imported(let packages) = outcome else {
        Issue.record("not imported: \(String(describing: outcome))")
        return
      }
      #expect(packages.map(\.name) == ["release-kit"] && packages.first?.kind == .plugin)
      #expect(sent(client) == ["inspect_extension_source", "import_extension"])
    }

    @Test func a021DaemonSaysASourceIsOnlyAMarketplace() async throws {
      let client = await connected(version: "0.2.1")
      defer { client.stop() }
      let outcome = try await ExtensionImport.importSource("acme/agent-plugins", client: client)
      #expect(outcome == .step(.none(source: "acme/agent-plugins", marketplace: true, truncated: false)))
    }

    @Test func anOlderDaemonOfTheGenerationImportsTheFolderInOneStep() async throws {
      let client = await connected(version: "0.2.0")
      defer { client.stop() }
      #expect(!client.offersSourceInspection)
      let outcome = try await ExtensionImport.importSource("~/skills/tidy-notes", client: client)
      guard case .imported(let packages) = outcome else {
        Issue.record("not imported: \(String(describing: outcome))")
        return
      }
      #expect(packages.map(\.name) == ["tidy-notes"])
      #expect(sent(client) == ["import_extension"])
    }
  }
#endif
