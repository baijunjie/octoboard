import Foundation
import OctoboardClient
import OctoboardTransport
import Testing

@testable import OctoboardFeatures

/// A saved list that cannot be read, or not be written, loses nothing: not the file's bytes, a device or a key.
@MainActor
@Suite struct SavedDevicesStorageTests {
  private let installed = Device(
    name: "Studio", user: "me", host: "studio.invalid", fingerprint: "SHA256:host", authentication: .deviceKey,
    deviceKey: DeviceKeyRecord(file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone"))
  private let added = Device(user: "you", host: "box.invalid")
  private let key = Data([1])

  /// A repository in a directory of its own, holding the key of `installed`.
  private func repository() throws -> DeviceRepository {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("devices-\(UUID().uuidString)")
    let keys = HeldKeys()
    try keys.save(key, for: installed.id)
    return DeviceRepository(file: directory.appendingPathComponent("devices.json"), keys: keys)
  }

  private func model(_ repository: DeviceRepository) -> SavedDevices {
    SavedDevices(
      connected: ConnectedDevices(), repository: repository, connector: Unreachable(), appName: "Octoboard")
  }

  private func setPermissions(_ permissions: Int, of url: URL) throws {
    try FileManager.default.setAttributes([.posixPermissions: permissions], ofItemAtPath: url.path)
  }

  private func discard(_ repository: DeviceRepository) {
    try? FileManager.default.removeItem(at: repository.file.deletingLastPathComponent())
  }

  @Test func theFirstDeviceIsSavedWhereThereIsNoFileYet() throws {
    let repository = try repository()
    defer { discard(repository) }
    let saved = model(repository)
    #expect(saved.problem == nil)
    saved.save(added)
    #expect(saved.problem == nil)
    #expect(saved.devices == [added])
    #expect(try repository.load() == [added])
  }

  @Test func anUnreadableListIsNotReplacedAndASaveOnceItIsReadableKeepsItsDevices() throws {
    let repository = try repository()
    defer { discard(repository) }
    try repository.save([installed])
    let bytes = try Data(contentsOf: repository.file)
    try setPermissions(0, of: repository.file)

    let saved = model(repository)
    #expect(saved.problem?.kind == .list)
    saved.save(added)
    #expect(saved.problem?.kind == .save)
    #expect(saved.devices.isEmpty)

    try setPermissions(0o600, of: repository.file)
    #expect(try Data(contentsOf: repository.file) == bytes)
    #expect(try repository.keys.key(for: installed.id) == key)

    saved.save(added)
    #expect(saved.problem == nil)
    #expect(saved.devices == [installed, added])
    #expect(try repository.load() == [installed, added])
    #expect(try repository.keys.key(for: installed.id) == key)
  }

  @Test func anUnreadableListIsReadAgainAsTheAppBecomesActive() throws {
    let repository = try repository()
    defer { discard(repository) }
    try repository.save([installed])
    try setPermissions(0, of: repository.file)
    let saved = model(repository)
    #expect(!saved.loadIfNeeded())
    #expect(saved.problem?.kind == .list)

    try setPermissions(0o600, of: repository.file)
    #expect(saved.loadIfNeeded())
    #expect(saved.problem == nil)
    #expect(saved.devices == [installed])
  }

  @Test func aListThatCannotBeUnderstoodIsNotReplaced() throws {
    let repository = try repository()
    defer { discard(repository) }
    try repository.save([installed])
    let bytes = Data(#"{"version":2,"entries":[]}"#.utf8)
    try bytes.write(to: repository.file)
    let saved = model(repository)
    #expect(saved.problem?.kind == .list)
    saved.save(added)
    #expect(saved.problem?.kind == .save)
    #expect(try Data(contentsOf: repository.file) == bytes)
    #expect(try repository.keys.key(for: installed.id) == key)
  }

  @Test func aChangeThatCannotBeSavedLeavesTheDeviceItsConnectionAndItsKey() throws {
    let repository = try repository()
    defer { discard(repository) }
    try repository.save([installed])
    let bytes = try Data(contentsOf: repository.file)
    let saved = model(repository)
    saved.connect(installed)
    defer { saved.disconnect(installed) }
    let directory = repository.file.deletingLastPathComponent()
    try setPermissions(0o500, of: directory)
    defer { try? setPermissions(0o700, of: directory) }

    var moved = installed
    moved.host = "other.invalid"
    var otherAccount = installed
    otherAccount.user = "other"
    let changes: [(StorageProblem.Kind, () -> Void)] = [
      (.save, { saved.save(moved) }),
      (.save, { saved.save(otherAccount, confirmed: saved.keyGiveUp(by: otherAccount)) }),
      (.save, { saved.setDeviceKey(installed, enabled: false) }),
      (.remove, { saved.remove(installed) }),
    ]
    for (kind, change) in changes {
      saved.problem = nil
      change()
      #expect(saved.problem?.kind == kind)
      #expect(saved.devices == [installed])
      #expect(saved.turningKeyOff.isEmpty)
      #expect(saved.client(of: installed) != nil)
      #expect(try Data(contentsOf: repository.file) == bytes)
      #expect(try repository.keys.key(for: installed.id) == key)
    }
  }
}
