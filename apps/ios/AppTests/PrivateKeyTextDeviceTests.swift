import Foundation
import OctoboardClient
import OctoboardTransport
import Testing

@testable import OctoboardFeatures

/// Keys held in memory, so no test touches the keychain.
final class HeldKeys: DeviceKeyStore, @unchecked Sendable {
  private let lock = NSLock()
  private var keys: [Device.ID: Data] = [:]
  func key(for device: Device.ID) throws -> Data? { lock.withLock { keys[device] } }
  func save(_ key: Data, for device: Device.ID) throws { lock.withLock { keys[device] = key } }
  func delete(for device: Device.ID) throws { _ = lock.withLock { keys.removeValue(forKey: device) } }
  func storedDevices() throws -> [Device.ID] { lock.withLock { Array(keys.keys) } }
}

/// A connector that reaches no machine, so taking a key back never leaves the test.
struct Unreachable: RemoteHostConnector {
  func connect(to device: Device, credential: Credential, hostKey: HostKeyPolicy) async throws -> any RemoteHost {
    throw ConnectError.unreachable("not in tests")
  }
}

/// The device form and the saved list with a device that signs in with pasted private key text: the key added keeps
/// that method for when it goes, the picker shows it again at once, and an edit never brings the key back.
@MainActor
@Suite struct PrivateKeyTextDeviceTests {
  private let installed = Device(
    name: "Studio", user: "me", host: "studio.local", fingerprint: "SHA256:host", authentication: .deviceKey,
    deviceKey: DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone", previousAuthentication: .privateKeyText))

  private func saved(_ devices: [Device]) throws -> SavedDevices {
    let repository = DeviceRepository(
      file: FileManager.default.temporaryDirectory.appendingPathComponent("devices-\(UUID().uuidString).json"),
      keys: HeldKeys())
    try repository.save(devices)
    return SavedDevices(
      connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Octoboard")
  }

  private func nextPrompt(_ devices: SavedDevices) async throws -> PendingPrompt {
    let end = ContinuousClock.now + .seconds(5)
    while devices.prompts.isEmpty && ContinuousClock.now < end { await Task.yield() }
    return try #require(devices.prompts.first)
  }

  @Test func changingMethodBeforeFirstSignInRetiresThePromptAndUsesTheSavedChoice() async throws {
    var draft = DeviceDraft()
    draft.user = "me"
    draft.host = "studio.invalid"
    draft.authentication = .privateKeyText
    let original = try #require(draft.device())
    let devices = try saved([])
    devices.save(original)
    #expect(devices.client(of: original) == nil)
    let first = devices.connect(original)
    let key = try await nextPrompt(devices)
    guard case .privateKeyText = key.kind else { Issue.record("Expected a private key"); return }

    var edit = DeviceDraft(original)
    edit.authentication = .password
    devices.save(try #require(edit.device()))
    #expect(devices.prompts.isEmpty)
    #expect(devices.client(of: original) == nil)
    let second = devices.connect(original)
    #expect(first !== second)
    let password = try await nextPrompt(devices)
    guard case .password = password.kind else { Issue.record("Expected a password"); return }
    devices.answer(key.id, privateKeyText: nil)
    #expect(devices.prompts.map(\.id) == [password.id])

    devices.save(original)
    #expect(devices.prompts.isEmpty)
    devices.connect(password.device)
    let again = try await nextPrompt(devices)
    guard case .privateKeyText = again.kind else { Issue.record("Expected a private key again"); return }
    #expect(devices.prompts.count == 1)
    devices.disconnect(original)
  }

  @Test func editingTheMethodKeepsAPinLearnedWhileEditingUnlessExplicitlyCleared() throws {
    var device = Device(user: "me", host: "studio.invalid")
    var draft = DeviceDraft(device)
    device.fingerprint = "SHA256:host"
    draft.authentication = .privateKeyText
    let edited = try #require(draft.device(current: device))
    let devices = try saved([device])
    devices.save(edited)
    #expect(devices.devices.first?.fingerprint == device.fingerprint)
    #expect(devices.client(of: device) == nil)
    var clear = DeviceDraft(edited)
    clear.fingerprint = ""
    #expect(clear.device(current: edited)?.fingerprint == nil)
  }

  @Test func theFormOfADeviceWithItsKeyShowsHowItSignedInBefore() {
    #expect(DeviceDraft(installed).authentication == .privateKeyText)
    var plain = installed
    plain.authentication = .password
    plain.deviceKey = DeviceKeyRecord()
    #expect(DeviceDraft(plain).authentication == .password)
  }

  @Test func savingTheFormKeepsTheKeyWhileAddedAndNeverBringsItBack() throws {
    var draft = DeviceDraft(installed)
    draft.name = "Studio Mac"
    let kept = try #require(draft.device(current: installed))
    #expect(kept.authentication == .deviceKey)
    #expect(kept.deviceKey == installed.deviceKey)
    // Turned off while the form was open: saving keeps it off, with the method the picker shows.
    let off = installed.keyTurnedOff()
    let restored = try #require(draft.device(current: off))
    #expect(restored.authentication == .privateKeyText)
    #expect(restored.deviceKey == DeviceKeyRecord(declined: true))
    draft.authentication = .password
    #expect(draft.device(current: off)?.authentication == .password)
  }

  @Test func turningTheKeyOffGoesBackToThePastedKeyAndAnEditDoesNotUndoIt() async throws {
    let devices = try saved([installed])
    devices.setDeviceKey(installed, enabled: false)
    let off = try #require(devices.devices.first)
    #expect(off.authentication == .privateKeyText)
    #expect(off.deviceKey == DeviceKeyRecord(declined: true))
    // A form opened before the key went off saves without bringing it back.
    var draft = DeviceDraft(installed)
    draft.name = "Renamed"
    devices.save(try #require(draft.device(current: off)))
    #expect(devices.devices.first?.authentication == .privateKeyText)
    #expect(devices.devices.first?.name == "Renamed")
    // An older copy that still has the key does not bring it back either.
    devices.save(installed)
    #expect(devices.devices.first?.authentication == .privateKeyText)
    // The method can be chosen again once the key is off.
    var chosen = try #require(devices.devices.first)
    chosen.authentication = .password
    devices.save(chosen)
    #expect(devices.devices.first?.authentication == .password)
  }
}
