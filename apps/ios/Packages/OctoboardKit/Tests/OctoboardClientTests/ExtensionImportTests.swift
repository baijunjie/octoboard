import Foundation
import OctoboardProtocol
import OctoboardTransport
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// The Import sheet's steps (`docs/product/skills-and-plugins-settings.md`, "The Import dialog"): a daemon from 0.2.1
/// is asked what a source holds first and imports the skills chosen; an older daemon of the generation imports the
/// source in one step with `import_extension`.
@Suite struct ExtensionImportVersionTests {
  @Test(arguments: [
    ("0.2.1", true), ("0.2.2", true), ("0.3.0", true), ("1.0.0", true), ("0.2.10", true), ("0.2.1+local", true),
    ("0.2.2-beta.1", true), ("0.2.0", false), ("0.2.0-beta.4", false), ("0.2.1-beta.1", false), ("0.1.9", false),
    ("dev", false), ("", false), ("v0.2.1", false),
  ])
  func aDaemonInspectsSourcesFrom021(version: String, inspects: Bool) {
    #expect(DaemonVersion(daemonVersion: version, generation: 7).offersSourceInspection == inspects)
  }
}

@Suite struct ExtensionImportStepTests {
  private let listing = ExtensionImport.Listing(
    source: "o/r",
    skills: [.init(path: "b", name: "B"), .init(path: "a", name: "A"), .init(path: "c", name: "C")],
    marketplace: false, truncated: false)

  @Test func theChosenPathsKeepTheListingsOrder() {
    #expect(ExtensionImport.chosenPaths(listing, chosen: ["c", "b"]) == ["b", "c"])
  }

  @Test func theToggleChoosesAllUntilAllAreChosenThenNone() {
    #expect(ExtensionImport.toggled(listing, chosen: []) == ["a", "b", "c"])
    #expect(ExtensionImport.toggled(listing, chosen: ["a"]) == ["a", "b", "c"])
    #expect(ExtensionImport.allChosen(listing, chosen: ["a", "b", "c"]))
    #expect(ExtensionImport.toggled(listing, chosen: ["a", "b", "c"]).isEmpty)
  }

  @Test func aNoteStandsForTheSourceItWasFoundForOnly() {
    let step = ExtensionImport.Step.none(source: "o/r", marketplace: true, truncated: false)
    #expect(ExtensionImport.noneStep(step, field: "o/r")?.marketplace == true)
    #expect(ExtensionImport.noneStep(step, field: "o/r2") == nil)
    #expect(ExtensionImport.noneStep(.source, field: "o/r") == nil)
  }

  @Test func theFieldsButtonsHideOnlyForAMarketplaceSearchedFully() {
    #expect(ExtensionImport.showsFieldActions(nil))
    #expect(!ExtensionImport.showsFieldActions((marketplace: true, truncated: false)))
    #expect(ExtensionImport.showsFieldActions((marketplace: true, truncated: true)))
    #expect(ExtensionImport.showsFieldActions((marketplace: false, truncated: true)))
    #expect(ExtensionImport.marketplaceNoteKey(truncated: false) == "settings.extensions.import.marketplaceOnly")
    #expect(
      ExtensionImport.marketplaceNoteKey(truncated: true) == "settings.extensions.import.marketplaceOnlyTruncated")
  }
}

private func packageFields(_ name: String) -> F.Fields {
  [
    "id": "x-\(name)", "kind": "skill", "origin": "import", "name": name, "skills": [["name": name, "dir": ""]],
    "auto_update": false, "enabled": true, "created_at": 0, "current_version": "v1",
    "versions": [["id": "v1", "path": "/v/v1", "installed_at": 0] as F.Fields],
  ]
}

/// A daemon that answers an inspection with `inspected` (the reply's fields past its type and id), an import of one
/// package with that package, and an import of skills with a package per path.
private func importingDaemon(version: String, inspected: F.Fields) async -> (DeviceClient, ScriptedLink) {
  let inspected = inspected
  return await connectedDaemon(version: version) { request, connection in
    guard let id = request.id else { return }
    switch request.body {
    case .inspectExtensionSource:
      var reply: F.Fields = ["type": "extension_source_inspected", "id": id]
      reply.merge(inspected) { _, new in new }
      connection.deliver(F.frame(reply))
    case .importExtension(let importing):
      connection.deliver(F.frame(["type": "extension_imported", "id": id, "extension": packageFields(importing.path)]))
    case .importExtensionSkills(let importing):
      connection.deliver(
        F.frame(["type": "extension_skills_imported", "id": id, "extensions": importing.skills.map(packageFields)]))
    default: break
    }
  }
}

private func sent(_ link: ScriptedLink) -> [ControlInput.RequestBody] {
  link.current?.sent.map(\.body).filter { $0 != .ping } ?? []
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct ExtensionImportDaemonTests {
  @Test func belowVersion021TheSourceIsImportedInOneStep() async throws {
    let (client, link) = await importingDaemon(version: "0.2.0", inspected: [:])
    defer { client.stop() }
    #expect(!client.offersSourceInspection)
    let outcome = try await ExtensionImport.importSource("~/skills/tidy", client: client)
    #expect(outcome == .imported([try package(packageFields("~/skills/tidy"))]))
    #expect(sent(link) == [.importExtension(.init(path: "~/skills/tidy"))])
  }

  @Test func aSourceThatIsOnePackageIsInspectedThenImported() async throws {
    let (client, link) = await importingDaemon(
      version: "0.2.1",
      inspected: [
        "package": ["kind": "plugin", "name": "kit"] as F.Fields, "skills": [F.Fields](),
        "marketplace": false,
      ])
    defer { client.stop() }
    let outcome = try await ExtensionImport.importSource("o/kit", client: client)
    #expect(outcome == .imported([try package(packageFields("o/kit"))]))
    #expect(sent(link) == [.inspectExtensionSource(.init(source: "o/kit")), .importExtension(.init(path: "o/kit"))])
  }

  @Test func aSourceHoldingSkillsListsThemNoneChosenAndImportsTheChosenInOrder() async throws {
    let (client, link) = await importingDaemon(
      version: "0.2.1",
      inspected: [
        "skills": [["path": "s/a", "name": "a"] as F.Fields, ["path": "s/b", "name": "b", "description": "B"]],
        "marketplace": true, "truncated": true,
      ])
    defer { client.stop() }
    let outcome = try await ExtensionImport.importSource("o/r", client: client)
    guard case .step(.skills(let listing, let chosen)) = outcome else {
      Issue.record("no list: \(outcome)")
      return
    }
    #expect(chosen.isEmpty && listing.marketplace && listing.truncated && listing.source == "o/r")
    #expect(listing.skills.map(\.path) == ["s/a", "s/b"])
    let packages = try await ExtensionImport.importChosen(listing, chosen: ["s/b", "s/a"], client: client)
    #expect(packages.map(\.name) == ["s/a", "s/b"])
    #expect(sent(link).last == .importExtensionSkills(.init(source: "o/r", skills: ["s/a", "s/b"])))
  }

  @Test(arguments: [(true, false), (false, true), (true, true)])
  func aSourceListingNoSkillMovesToTheNote(marketplace: Bool, truncated: Bool) async throws {
    var inspected: F.Fields = ["skills": [F.Fields](), "marketplace": marketplace]
    if truncated { inspected["truncated"] = true }
    let (client, link) = await importingDaemon(version: "0.2.1", inspected: inspected)
    defer { client.stop() }
    let outcome = try await ExtensionImport.importSource("o/m", client: client)
    #expect(outcome == .step(.none(source: "o/m", marketplace: marketplace, truncated: truncated)))
    #expect(sent(link) == [.inspectExtensionSource(.init(source: "o/m"))])
  }

  @Test func aReplyFindingNothingIsRefusedAsNotRecognised() async throws {
    let (client, _) = await importingDaemon(
      version: "0.2.1", inspected: ["skills": [F.Fields](), "marketplace": false])
    defer { client.stop() }
    await #expect(
      throws: RequestError.daemon(
        DaemonError(code: "extension_not_recognised", params: ["path": "o/x"], message: "o/x is not a skill or plugin"))
    ) {
      try await ExtensionImport.importSource("o/x", client: client)
    }
  }
}

private func package(_ fields: F.Fields) throws -> ControlOutput.ExtensionPackage {
  try JSONDecoder().decode(
    ControlOutput.ExtensionPackage.self, from: JSONSerialization.data(withJSONObject: fields))
}
