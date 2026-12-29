import Foundation
import OctoboardClient
import Testing

@testable import OctoboardFeatures
@testable import OctoboardTransport

private struct FailingCleanup: DirectKeyStore {
  func load(for grant: DirectGrant) throws -> Data { throw DirectFailure.keyUnavailable }
  func save(_ keys: Data, for grant: DirectGrant) throws {}
  func delete(for grant: DirectGrant) throws { throw DirectFailure.keyUnavailable }
  func prune(keeping: Set<Data>) throws { throw DirectFailure.keyUnavailable }
  func revoke(_ grant: DirectGrant) throws {}
  func current(_ grant: DirectGrant) throws -> DirectGrant { grant }
  func replace(_ previous: DirectGrant, with grant: DirectGrant, keys: Data) throws {}
}

private final class RejectedSession: DirectSession {
  func open() async throws -> any DirectStream { throw DirectFailure.mismatch }
  func close() async {}
}

private final class PairingFixture: DirectClient, DirectProvisional {
  let code = "224064"
  let expires = Int64(Date().timeIntervalSince1970 * 1000) + 90_000
  let grant = DirectGrant(
    origin: "wss://new.example.org", computer: Data(repeating: 1, count: 32),
    device: Data(repeating: 4, count: 32), room: Data(repeating: 5, count: 32),
    version: 1, computerMax: 1, clientMax: 1)
  var link: String {
    get throws {
      DirectInvitation.scheme + "v1/"
        + (try JSONEncoder().encode(["issued_at": expires - 120_000, "expires_at": expires])).directString
    }
  }
  func inspect(_ uri: String) async throws -> DirectTarget {
    DirectTarget(name: "Studio", origin: grant.origin, computer: grant.computer, expiresAt: expires, ssh: nil)
  }
  func pair(_ uri: String, name: String, kind: DirectDeviceKind) async throws -> any DirectProvisional { self }
  func reconnect(_ grant: DirectGrant, manualRetry: Bool) async throws -> any DirectSession {
    throw DirectFailure.offline
  }
  func cancel() {}
  func waitForApproval() async throws -> (DirectGrant, any DirectSession) { throw DirectFailure.limit }
}

@MainActor
@Suite(.timeLimit(.minutes(1))) struct DirectDeviceTests {
  @Test(arguments: [true, false])
  func onlyAnExplicitChoiceAttachesToAnExistingDevice(attach: Bool) throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let repository = DeviceRepository(file: file, keys: HeldKeys())
    let old = Device(name: "Studio", user: "alice", host: "studio.invalid", fingerprint: "SHA256:original")
    try repository.save([old])
    let connected = ConnectedDevices()
    let saved = SavedDevices(connected: connected, repository: repository, connector: Unreachable(), appName: "Test")
    let grant = DirectGrant(
      origin: "wss://direct.example.org", computer: Data(repeating: 1, count: 32),
      device: Data(repeating: 2, count: 32), room: Data(repeating: 3, count: 32),
      version: 1, computerMax: 1, clientMax: 1)
    let target = DirectTarget(name: old.name, origin: grant.origin, computer: grant.computer, expiresAt: 0, ssh: nil)
    let paired = try saved.installDirect(
      grant, target: target, existing: attach ? old : nil, session: RejectedSession())
    defer { saved.disconnect(paired) }
    let restored = try repository.load()
    #expect(restored.count == (attach ? 1 : 2))
    #expect(restored.last == paired)
    #expect((old.id == paired.id) == attach)
    #expect(paired.hasSSH == attach)
    #expect(paired.fingerprint == (attach ? old.fingerprint : nil))
    #expect(saved.switchToSSH(paired) == nil)
    if attach {
      #expect(DeviceDraft(paired).device()?.direct == grant)
    } else {
      #expect(restored.first == old)
    }
  }

  @Test(arguments: [false, true])
  func renamingKeepsTheSavedRoutesAndTheOpenConnection(withSSH: Bool) throws {
    let id = Device.ID.make()
    var before =
      withSSH
      ? Device(
        id: id, name: "Studio", user: "dev", host: "studio.invalid", port: 2222, fingerprint: "SHA256:host",
        octoboarddPath: "/opt/bin/octoboardd", authentication: .deviceKey,
        deviceKey: DeviceKeyRecord(file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone"))
      : Device(id: id, name: "Studio", user: "", host: "")
    let grant = PairingFixture().grant
    before.direct = grant
    let store = DirectKeychain(service: "test.direct." + UUID().uuidString)
    let directKey = Data([1, 2, 3])
    defer { try? store.delete(for: grant) }
    try store.save(directKey, for: grant)

    try withDevices([before], directStore: store) { saved, connected, repository in
      let sshKey = Data([4, 5, 6])
      if withSSH { try repository.keys.save(sshKey, for: id) }
      let link = ScriptedLink(deviceID: id.rawValue)
      let client = connected.add(id: id.rawValue, name: before.name, link: link)
      defer { connected.remove(id: id.rawValue) }
      connected.selectedID = id.rawValue
      let connection = try #require(link.current)

      var draft = DeviceDraft(before)
      draft.name = "  Editing Mac  "
      #expect(draft.isValid)
      let edited = try #require(draft.device(current: saved.device(clientID: id.rawValue)))
      #expect(saved.save(edited))

      var after = before
      after.name = "Editing Mac"
      #expect(saved.devices == [after])
      let stored = try repository.load()
      #expect(stored == [after])
      #expect(connected.selected === client)
      #expect(client.name == after.name)
      #expect(link.current === connection)
      #expect(link.attempts == 1)
      #expect(try store.load(for: grant) == directKey)
      if withSSH { #expect(try repository.keys.key(for: id) == sshKey) }
    }
  }

  @Test(arguments: ["", " \t\n"])
  func aDirectOnlyEditRequiresAName(name: String) {
    var device = Device(name: "Studio", user: "", host: "")
    device.direct = PairingFixture().grant
    var draft = DeviceDraft(device)
    draft.name = name
    #expect(!draft.isValid)
    #expect(draft.device(current: device) == nil)
  }

  @Test(arguments: [false, true])
  func editingAnSSHDeviceKeepsItsValidationAndHostAsTheDefaultName(withDirect: Bool) throws {
    var device = Device(name: "Studio", user: "dev", host: "studio.invalid")
    if withDirect { device.direct = PairingFixture().grant }
    var draft = DeviceDraft(device)
    draft.name = " "
    #expect(draft.isValid)
    let edited = try #require(draft.device(current: device))
    #expect(edited.displayName == device.host)
    #expect(edited.direct == device.direct)

    var invalid = draft
    invalid.host = ""
    #expect(!invalid.isValid)
    #expect(invalid.device(current: device) == nil)
    invalid = draft
    invalid.user = ""
    #expect(!invalid.isValid)
    #expect(invalid.device(current: device) == nil)
    invalid = draft
    invalid.port = "65536"
    #expect(!invalid.isValid)
    #expect(invalid.device(current: device) == nil)
  }

  @Test(arguments: [false, true])
  func aDirectOnlyDraftDoesNotRestoreAnOutdatedDevice(remove: Bool) throws {
    var device = Device(name: "Studio", user: "", host: "")
    device.direct = PairingFixture().grant
    try withDevices([device]) { saved, _, repository in
      var draft = DeviceDraft(device)
      draft.name = "Editing Mac"
      let overSSH = Device(id: device.id, name: device.name, user: "dev", host: "studio.invalid")
      if remove {
        saved.remove(device)
      } else {
        try #require(saved.save(overSSH))
      }
      let expected = remove ? [] : [overSSH]
      try #require(saved.devices == expected)

      #expect(draft.device(current: saved.device(clientID: device.id.rawValue)) == nil)
      let stored = try repository.load()
      #expect(stored == expected)
    }
  }

  @Test func aDirectOnlyEditKeepsChangesMadeToTheSavedRoutes() throws {
    var before = Device(name: "Studio", user: "", host: "")
    let grant = PairingFixture().grant
    before.direct = grant
    var draft = DeviceDraft(before)
    draft.name = "Editing Mac"

    var current = Device(id: before.id, name: before.name, user: "dev", host: "studio.invalid", port: 2222)
    current.direct = DirectGrant(
      origin: grant.origin, computer: grant.computer, device: grant.device, room: grant.room, version: 2,
      computerMax: 2, clientMax: 2)
    var expected = current
    expected.name = draft.name
    let edited = try #require(draft.device(current: current))
    #expect(edited == expected)
  }

  @Test func aFailedRenameKeepsTheStoredAndDisplayedNames() throws {
    var device = Device(name: "Studio", user: "", host: "")
    device.direct = PairingFixture().grant
    try withDevices([device]) { saved, connected, repository in
      let id = device.id.rawValue
      let client = connected.add(id: id, name: device.name, link: ScriptedLink(deviceID: id))
      defer { connected.remove(id: id) }
      let directory = repository.file.deletingLastPathComponent()
      try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
      defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path) }

      var draft = DeviceDraft(device)
      draft.name = "Editing Mac"
      let edited = try #require(draft.device(current: saved.device(clientID: id)))
      #expect(!saved.save(edited))
      #expect(saved.problem?.kind == .save)
      #expect(saved.devices == [device])
      let stored = try repository.load()
      #expect(stored == [device])
      #expect(saved.client(of: device) === client)
      #expect(client.name == device.name)
    }
  }

  private func withDevices(
    _ devices: [Device], directStore: any DirectKeyStore = FailingCleanup(),
    _ test: (SavedDevices, ConnectedDevices, DeviceRepository) throws -> Void
  ) throws {
    let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let repository = DeviceRepository(file: directory.appending(path: "devices.json"), keys: HeldKeys())
    try repository.save(devices)
    let connected = ConnectedDevices()
    let saved = SavedDevices(
      connected: connected, repository: repository, connector: Unreachable(), appName: "Test", directStore: directStore)
    try test(saved, connected, repository)
  }

  @Test func aDirectDeviceOwnsItsPushBindingWithoutAnSSHKey() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let repository = DeviceRepository(file: file, keys: HeldKeys())
    var direct = Device(name: "Studio", user: "", host: "")
    direct.direct = PairingFixture().grant
    let first = Device(name: "SSH", user: "dev", host: "studio.invalid", fingerprint: "SHA256:abc")
    let alias = Device(name: "Alias", user: "dev", host: "alias.invalid", fingerprint: "abc")
    let other = Device(name: "Other", user: "ops", host: "alias.invalid", fingerprint: "abc")
    try repository.save([direct, first, alias, other])
    let saved = SavedDevices(
      connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Test")
    #expect(saved.sameAccount(direct.id.rawValue, direct.id.rawValue))
    #expect(!saved.sameAccount("missing", "missing"))
    #expect(!saved.sameAccount(direct.id.rawValue, alias.id.rawValue))
    #expect(saved.sameAccount(first.id.rawValue, alias.id.rawValue))
    #expect(!saved.sameAccount(first.id.rawValue, other.id.rawValue))
  }

  @Test func cleanupFailuresDoNotReportFailedDeviceChanges() async throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let repository = DeviceRepository(file: file, keys: HeldKeys())
    let fixture = PairingFixture()
    var old = Device(name: "Studio", user: "", host: "")
    old.direct = DirectGrant(
      origin: fixture.grant.origin, computer: fixture.grant.computer,
      device: Data(repeating: 2, count: 32), room: Data(repeating: 3, count: 32),
      version: 1, computerMax: 1, clientMax: 1)
    try repository.save([old])
    let saved = SavedDevices(
      connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Test",
      directStore: FailingCleanup())
    #expect(saved.cleanupWarning != nil && saved.problem == nil)
    saved.cleanupWarning = nil
    let target = try await fixture.inspect(fixture.link)
    let replacement = try saved.installDirect(
      fixture.grant, target: target, existing: old, session: RejectedSession())
    #expect(saved.cleanupWarning != nil && saved.problem == nil)
    #expect(try repository.load() == [replacement])
    saved.cleanupWarning = nil
    saved.remove(replacement)
    #expect(saved.cleanupWarning != nil && saved.problem == nil)
    #expect(try repository.load().isEmpty)
    saved.cleanupWarning = nil
    await #expect(throws: DirectFailure.expired) {
      try await saved.finishPairing(
        fixture.grant, target: target, existing: nil, session: RejectedSession(), deadline: .now)
    }
    #expect(saved.cleanupWarning != nil && saved.problem == nil)
  }

  @Test func pairingPreservesEditsAndDistinguishesAnotherComputer() async throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let spent = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { for path in [file, spent] { try? FileManager.default.removeItem(at: path) } }
    let repository = DeviceRepository(file: file, keys: HeldKeys())
    let fixture = PairingFixture()
    let old = Device(name: "Studio", user: "alice", host: "studio.invalid")
    var direct = Device(name: "Other", user: "", host: "")
    direct.direct = DirectGrant(
      origin: "wss://old.example.org", computer: fixture.grant.computer,
      device: Data(repeating: 2, count: 32), room: Data(repeating: 3, count: 32), version: 1, computerMax: 1,
      clientMax: 1)
    try repository.save([old, direct])
    let saved = SavedDevices(
      connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Test")
    func model(_ selected: Device?) -> DirectPairing {
      DirectPairing(
        saved: saved, client: fixture, existing: selected, ledger: DirectInvitations(file: spent), kind: .phone,
        ssh: { _ in Issue.record("Unexpected SSH") }, close: { Issue.record("Unexpected dismissal") }, pasting: true)
    }
    let duplicate = model(old)
    duplicate.text = try fixture.link
    duplicate.interrupt(background: true)
    #expect(duplicate.pasting && duplicate.text.isEmpty)
    duplicate.inspect(try fixture.link, at: .now)
    await duplicate.work?.value
    #expect(duplicate.error == .duplicate)
    let changed = model(direct)
    changed.inspect(try fixture.link, at: .now)
    await changed.work?.value
    #expect(changed.replacing == direct)
    #expect(changed.target?.origin == fixture.grant.origin)
    changed.request()
    await changed.work?.value
    await changed.work?.value
    #expect(changed.error == .limit && changed.uncertain)
    changed.interrupt(background: true)
    #expect(changed.uncertain)
    var edited = old
    edited.name = "Renamed"
    #expect(saved.save(edited))
    #expect(saved.pairingRecord(old)?.name == edited.name)
    edited.host = "changed.invalid"
    #expect(saved.save(edited))
    #expect(saved.pairingRecord(old) == nil)
    let target = try await fixture.inspect(fixture.link)
    #expect(throws: DirectFailure.deviceChanged) {
      try saved.installDirect(fixture.grant, target: target, existing: old, session: RejectedSession())
    }
  }

  @Test func pastedLinksStayEditableUntilValid() async throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let ledger = DirectInvitations(file: file.appending(path: "spent"))
    let saved = SavedDevices(
      connected: ConnectedDevices(), repository: DeviceRepository(file: file, keys: HeldKeys()),
      connector: Unreachable(), appName: "Test")
    let peer = PairingFixture()
    let flow = DirectPairing(
      saved: saved, client: peer, existing: nil, ledger: ledger, kind: .phone,
      ssh: { _ in Issue.record("Unexpected fallback") }, close: { Issue.record("Unexpected dismissal") }, pasting: true)
    flow.text = "  \n "
    #expect(!flow.acceptsPaste)
    flow.text = " invalid "
    flow.inspect(flow.text, at: flow.pastedAt)
    await flow.work?.value
    #expect(flow.pasting && flow.invalidPaste && flow.text == " invalid ")
    #expect(flow.error == nil)
    flow.text = "  " + (try peer.link) + "\n"
    #expect(flow.acceptsPaste && !flow.invalidPaste)
    flow.inspect(flow.text, at: flow.pastedAt)
    await flow.work?.value
    #expect(flow.invitation != nil && flow.text.isEmpty && !flow.pasting)
    flow.request()
    flow.interrupt(background: true)
    #expect(flow.error == .cancelled && !flow.requested && flow.invitation == nil)
  }

  @Test func pairingNoticesWaitForTheWholeWindow() {
    #expect(!DirectNotices.ready(sheet: true, hosts: 1, clear: true))
    #expect(!DirectNotices.ready(sheet: false, hosts: 2, clear: true))
    #expect(!DirectNotices.ready(sheet: false, hosts: 1, clear: false))
    #expect(DirectNotices.ready(sheet: false, hosts: 1, clear: true))
  }

  @Test func onlyUsefulRecoveryActionsAreOffered() {
    #expect(
      Set(DirectFailure.allCases.filter { DirectPairing.rescan($0) }) == [
        .expired, .spent, .invalid, .rejected, .cancelled, .revoked, .duplicate,
      ])
    for failure in [DirectFailure.mismatch, .revoked, .incompatible, .deviceChanged, .disabled] {
      #expect(!failure.offersSSH)
    }
  }

  @Test func everyFailureHasLocalCopy() {
    for language in Bundle.main.localizations where language != "Base" {
      let l = Localizer(language: language)
      for key in [
        "uncertainBody", "active", "sshActive", "checking", "sending", "send", "unsaved", "replace", "remove",
        "aimDirect", "invalidCode",
      ] {
        #expect(!l.app("direct." + key).hasPrefix("direct."))
      }
      for failure in DirectFailure.allCases {
        let message = l.failureMessage(.direct(failure), name: "Studio", address: "")
        #expect(!message.title.hasPrefix("direct."))
        #expect(!message.text.hasPrefix("direct."))
      }
    }
  }

  #if targetEnvironment(simulator)
    @Test func cleanupRequiresAnIntactList() throws {
      let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: file) }
      let repository = DeviceRepository(file: file, keys: HeldKeys())
      let store = DirectKeychain(service: "test.direct." + UUID().uuidString)
      func grant(_ id: UInt8) -> DirectGrant {
        DirectGrant(
          origin: "wss://direct.example.org", computer: Data(repeating: id, count: 32),
          device: Data(repeating: id, count: 32), room: Data(repeating: 3, count: 32),
          version: 1, computerMax: 1, clientMax: 1)
      }
      defer { for id: UInt8 in [1, 2] { try? store.delete(for: grant(id)) } }
      for id: UInt8 in [1, 2] { try store.save(Data([id]), for: grant(id)) }
      try Data("broken".utf8).write(to: file)
      let saved = SavedDevices(
        connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Test",
        directStore: store)
      #expect(!saved.loadIfNeeded())
      #expect(try store.load(for: grant(2)) == Data([2]))
      var device = Device(name: "Studio", user: "", host: "")
      device.direct = grant(1)
      try repository.save([device])
      #expect(saved.loadIfNeeded())
      #expect(try store.load(for: grant(1)) == Data([1]))
      #expect(throws: DirectFailure.keyUnavailable) { try store.current(grant(2)) }
    }

    @Test(arguments: [true, false])
    func lateApprovalLeavesNoDeviceOrKeys(cancelled: Bool) async throws {
      let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: file) }
      let repository = DeviceRepository(file: file, keys: HeldKeys())
      let store = DirectKeychain(service: "test.direct." + UUID().uuidString)
      let saved = SavedDevices(
        connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Test",
        directStore: store)
      let pin = DirectGrant(
        origin: "wss://direct.example.org", computer: Data(repeating: 1, count: 32),
        device: Data(repeating: 2, count: 32), room: Data(repeating: 3, count: 32),
        version: 1, computerMax: 1, clientMax: 1)
      defer { try? store.delete(for: pin) }
      try store.save(Data([1]), for: pin)
      let target = DirectTarget(name: "Studio", origin: pin.origin, computer: pin.computer, expiresAt: 0, ssh: nil)
      let work = Task { @MainActor in
        return try await saved.finishPairing(
          pin, target: target, existing: nil, session: RejectedSession(),
          deadline: cancelled ? .now + .seconds(5) : .now)
      }
      if cancelled {
        work.cancel()
        await #expect(throws: CancellationError.self) { _ = try await work.value }
      } else {
        await #expect(throws: DirectFailure.expired) { _ = try await work.value }
      }
      #expect(throws: DirectFailure.keyUnavailable) { try store.current(pin) }
      #expect(try repository.load().isEmpty)
    }

    @Test func revocationCannotBeUndoneByALateVersionUpdate() async throws {
      let pin = DirectGrant(
        origin: "wss://direct.example.org", computer: Data(repeating: 1, count: 32),
        device: Data(repeating: 2, count: 32), room: Data(repeating: 3, count: 32),
        version: 1, computerMax: 1, clientMax: 1)
      let service = "test.direct." + UUID().uuidString
      let store = DirectKeychain(service: service)
      defer { try? store.delete(for: pin) }
      try store.save(Data([1]), for: pin)
      let substituted = DirectGrant(
        origin: pin.origin, computer: Data(repeating: 9, count: 32), device: pin.device, room: pin.room,
        version: 1, computerMax: 1, clientMax: 1)
      let bridge = DirectBridge(abi: .live, store: DirectKeychain(service: service))
      await #expect(throws: DirectFailure.mismatch) { _ = try await bridge.reconnect(substituted) }
      let updated = DirectGrant(
        origin: pin.origin, computer: pin.computer, device: pin.device, room: pin.room,
        version: 1, computerMax: 2, clientMax: 1)
      try store.replace(pin, with: updated, keys: Data([2]))
      #expect(try store.current(pin) == updated)
      #expect(try store.load(for: updated) == Data([2]))
      try store.revoke(pin)
      let reopened = DirectKeychain(service: service)
      #expect(throws: DirectFailure.revoked) { try reopened.current(pin) }
      #expect(throws: DirectFailure.revoked) { try reopened.replace(updated, with: updated, keys: Data([3])) }
    }
  #endif
}
