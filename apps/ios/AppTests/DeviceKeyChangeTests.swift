import Foundation
import OctoboardClient
import OctoboardTransport
import Testing

@testable import OctoboardFeatures

/// A key store that cannot be read, as a locked keychain's.
private struct LockedKeys: DeviceKeyStore {
  struct Locked: Error {}
  func key(for device: Device.ID) throws -> Data? { throw Locked() }
  func save(_ key: Data, for device: Device.ID) throws { throw Locked() }
  func delete(for device: Device.ID) throws { throw Locked() }
  func storedDevices() throws -> [Device.ID] { throw Locked() }
}

/// What an edit of a device does to its key: another address keeps it, and only what the user confirmed gives it up.
@MainActor
@Suite struct DeviceKeyChangeTests {
  private let installed = Device(
    name: "Studio", user: "me", host: "studio.invalid", fingerprint: "SHA256:host", authentication: .deviceKey,
    deviceKey: DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone", previousAuthentication: .privateKeyText))
  private let key = Data([1])

  private func model(_ device: Device, keys: any DeviceKeyStore) throws -> SavedDevices {
    let repository = DeviceRepository(
      file: FileManager.default.temporaryDirectory.appendingPathComponent("devices-\(UUID().uuidString).json"),
      keys: keys)
    try repository.save([device])
    return SavedDevices(
      connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Octoboard")
  }

  @Test(arguments: [true, false])
  func anotherAddressKeepsTheKeyWithoutAskingAndConnectsAgainOnlyWhereItWas(connected: Bool) throws {
    let keys = HeldKeys()
    try keys.save(key, for: installed.id)
    let saved = try model(installed, keys: keys)
    let client = connected ? saved.connect(installed) : nil
    var draft = DeviceDraft(installed)
    draft.host = "studio.tailnet.invalid"
    let moved = try #require(draft.device(current: installed))
    #expect(saved.keyGiveUp(by: moved) == nil)
    #expect(saved.save(moved))
    let device = try #require(saved.devices.first)
    #expect(device.host == "studio.tailnet.invalid")
    #expect(device.authentication == .deviceKey)
    #expect(device.fingerprint == installed.fingerprint)
    #expect(device.keyTarget == installed.keyTarget)
    #expect(try keys.key(for: installed.id) == key)
    #expect((saved.client(of: device) != nil) == connected)
    if let client { #expect(saved.client(of: device) !== client) }
    saved.disconnect(device)
  }

  @Test(arguments: [true, false])
  func aChangeThatGivesTheKeyUpIsSavedOnlyAsConfirmed(changesUser: Bool) throws {
    let keys = HeldKeys()
    try keys.save(key, for: installed.id)
    let saved = try model(installed, keys: keys)
    var draft = DeviceDraft(installed)
    if changesUser { draft.user = "other" } else { draft.fingerprint = "" }
    let change = try #require(draft.device(current: installed))
    let giveUp = try #require(saved.keyGiveUp(by: change))
    // Not confirmed: nothing changes.
    #expect(!saved.save(change))
    #expect(saved.devices == [installed])
    #expect(try keys.key(for: installed.id) == key)

    // Confirmed for the device as it was before another change.
    var renamed = installed
    renamed.name = "Studio Mac"
    #expect(saved.save(renamed))
    #expect(!saved.save(change, confirmed: giveUp))
    #expect(saved.devices == [renamed])
    #expect(try keys.key(for: installed.id) == key)

    let current = try #require(saved.keyGiveUp(by: change))
    #expect(saved.save(change, confirmed: current))
    let device = try #require(saved.devices.first)
    #expect(device.authentication == .privateKeyText)
    #expect(device.deviceKey == DeviceKeyRecord())
    #expect(device.fingerprint == change.fingerprint)
    #expect(try keys.key(for: installed.id) == nil)
  }

  @Test func aKeyThatCannotBeReadIsNotGivenUpUnsaid() throws {
    var plain = installed
    plain.authentication = .password
    plain.deviceKey = DeviceKeyRecord()
    let saved = try model(plain, keys: LockedKeys())
    var change = plain
    change.user = "other"
    let giveUp = try #require(saved.keyGiveUp(by: change))
    #expect(!saved.save(change))
    #expect(saved.problem == nil)
    // Confirmed, it could still not be taken back: nothing changes, and the user is told.
    #expect(!saved.save(change, confirmed: giveUp))
    #expect(saved.problem?.kind == .save)
    #expect(saved.devices == [plain])
  }

  /// A device that signs in with a password and whose line may be on its host.
  private var recorded: Device {
    var device = installed
    device.authentication = .password
    device.deviceKey = DeviceKeyRecord(file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone (3f9a12bc)")
    return device
  }

  @Test(.timeLimit(.minutes(1)), arguments: ["removed", "turned off", "moved to another account"])
  func aRecordedLineWhoseKeyIsGoneIsTold(change: String) async throws {
    let saved = try model(recorded, keys: HeldKeys())
    switch change {
    case "removed": saved.remove(recorded)
    case "turned off": saved.setDeviceKey(recorded, enabled: false)
    default:
      var other = recorded
      other.user = "other"
      let giveUp = try #require(saved.keyGiveUp(by: other))
      #expect(!saved.save(other))
      #expect(saved.save(other, confirmed: giveUp))
    }
    while saved.keyNotices.isEmpty { await Task.yield() }
    guard case .leftOnHost(let mark, _, _) = saved.keyNotices[0].outcome.line else {
      Issue.record("\(saved.keyNotices[0].outcome)")
      return
    }
    #expect(mark == "Octoboard on Phone (3f9a12bc)")
    // Turned off, the device goes on naming the line.
    if change == "turned off" { #expect(saved.devices.first?.deviceKey.mark == mark) }
  }

  @Test func aLineWhoseKeyCannotBeReadHoldsTheChangeUp() throws {
    for device in [recorded, installed] {
      let saved = try model(device, keys: LockedKeys())
      saved.remove(device)
      #expect(saved.problem?.kind == .remove)
      saved.setDeviceKey(device, enabled: false)
      #expect(saved.problem?.kind == .save)
      #expect(saved.devices == [device])
    }
  }
}
