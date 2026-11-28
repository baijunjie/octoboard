import Foundation
import OctoboardTransport
import Testing

@testable import OctoboardClient

/// A keychain held in memory, whose reads, listing or deletes can be made to fail.
private final class CleanupKeys: DeviceKeyStore, @unchecked Sendable {
  struct Refused: Error, CustomStringConvertible {
    var description: String { "the keychain refused" }
  }

  private let lock = NSLock()
  private var keys: [Device.ID: Data] = [:]
  var unreadable: Set<Device.ID> = []
  var undeletable: Set<Device.ID> = []
  var unlistable = false

  func key(for device: Device.ID) throws -> Data? {
    try lock.withLock {
      if unreadable.contains(device) { throw Refused() }
      return keys[device]
    }
  }

  func save(_ key: Data, for device: Device.ID) throws {
    lock.withLock { keys[device] = key }
  }

  func delete(for device: Device.ID) throws {
    try lock.withLock {
      if undeletable.contains(device) { throw Refused() }
      keys[device] = nil
    }
  }

  func storedDevices() throws -> [Device.ID] {
    try lock.withLock {
      if unlistable { throw Refused() }
      return keys.keys.sorted { $0.rawValue < $1.rawValue }
    }
  }
}

/// What a take-back was asked for, in the order it was asked.
private actor TakeBacks {
  private(set) var asked: [(device: Device, key: Data?)] = []
  func record(_ device: Device, _ key: Data?) { asked.append((device, key)) }
}

/// A take-back as the app's: the private key out of `keys`; the line taken out of the host for a device that signs in
/// with its key.
private func takingBack(_ keys: CleanupKeys, recording: TakeBacks? = nil)
  -> @Sendable (Device, Data?) async -> DeviceKeyRemoval.Outcome
{
  { device, key in
    await recording?.record(device, key)
    let line: DeviceKeyRemoval.Line = device.authentication == .deviceKey ? .removed : .notInstalled
    do {
      try keys.delete(for: device.id)
      return DeviceKeyRemoval.Outcome(line: line)
    } catch {
      return DeviceKeyRemoval.Outcome(line: line, privateKeyLeft: String(describing: error))
    }
  }
}

@Suite(.timeLimit(.minutes(1))) struct DeviceKeyCleanupTests {
  private let installed = Device(name: "Studio", user: "me", host: "studio.local", authentication: .deviceKey)
  private let keptOnly = Device(name: "Lab", user: "me", host: "lab.local")
  private let untouched = Device(name: "Spare", user: "me", host: "spare.local")
  private let key = Data(repeating: 7, count: 32)

  @Test func listsAnInstalledKeyAndAPrivateKeyKeptButNotADeviceWithNeither() throws {
    let keys = CleanupKeys()
    try keys.save(key, for: keptOnly.id)
    let listing = DeviceKeyCleanup.list([installed, keptOnly, untouched], keys: keys)
    #expect(listing.items.map(\.id) == [installed.id, keptOnly.id])
    #expect(listing.items.map(\.kind) == [.installed, .privateKeyOnly])
    #expect(listing.unreadable.isEmpty)
    #expect(!listing.isEmpty)
  }

  @Test func anInstalledKeyIsListedEvenWhenTheKeychainNoLongerHoldsItsPrivateHalf() {
    let listing = DeviceKeyCleanup.list([installed], keys: CleanupKeys())
    #expect(listing.items == [DeviceKeyCleanup.Item(device: installed, kind: .installed)])
  }

  @Test func aPrivateKeyOfADeviceNoLongerSavedIsListedAfterTheSavedOnes() throws {
    let keys = CleanupKeys()
    let gone = Device.ID(rawValue: "gone")
    try keys.save(key, for: gone)
    try keys.save(key, for: installed.id)
    let listing = DeviceKeyCleanup.list([installed], keys: keys)
    #expect(listing.items == [.init(device: installed, kind: .installed), .init(orphan: gone)])
  }

  @Test func aDeviceWhoseKeyIsBeingTurnedOffIsLeftOut() throws {
    let keys = CleanupKeys()
    try keys.save(key, for: installed.id)
    #expect(DeviceKeyCleanup.list([installed], keys: keys, busy: [installed.id]).isEmpty)
  }

  @Test func aKeychainThatWillNotAnswerKeepsTheDeviceAsUnreadable() {
    let keys = CleanupKeys()
    keys.unreadable = [keptOnly.id]
    let listing = DeviceKeyCleanup.list([keptOnly, untouched], keys: keys)
    #expect(listing.items.isEmpty)
    #expect(listing.unreadable == [.init(device: keptOnly, detail: "the keychain refused")])
    #expect(!listing.isEmpty)
  }

  @Test func anUnreadDeviceListTakesNoKeyForOneOfADeviceNoLongerSaved() throws {
    let keys = CleanupKeys()
    try keys.save(key, for: keptOnly.id)
    let listing = DeviceKeyCleanup.list([], keys: keys, devicesUnread: "the file is damaged")
    #expect(listing.items.isEmpty)
    #expect(DeviceKeyCleanup.targets(listing).isEmpty)
    #expect(listing.unreadable.map(\.detail) == ["the file is damaged"])
  }

  @Test func savedDevicesOrAKeychainListingThatCouldNotBeReadMakeTheListingIncomplete() {
    let keys = CleanupKeys()
    keys.unlistable = true
    let unlisted = DeviceKeyCleanup.list([], keys: keys)
    #expect(unlisted.unreadable == [.init(device: nil, detail: "the keychain refused")])
    #expect(!unlisted.isEmpty)
    let unread = DeviceKeyCleanup.list([], keys: CleanupKeys(), devicesUnread: "the file is damaged")
    #expect(unread.unreadable == [.init(device: nil, detail: "the file is damaged")])
    #expect(!unread.isEmpty)
  }

  @Test func nothingInEffectIsEmpty() {
    #expect(DeviceKeyCleanup.list([untouched], keys: CleanupKeys()).isEmpty)
  }

  @Test func removeAllTriesTheDevicesTheKeychainWouldNotAnswerAbout() {
    let listing = DeviceKeyCleanup.Listing(
      items: [.init(device: installed, kind: .installed)],
      unreadable: [.init(device: keptOnly, detail: "x"), .init(device: nil, detail: "y")])
    #expect(DeviceKeyCleanup.targets(listing).map(\.id) == [installed.id, keptOnly.id])
    #expect(DeviceKeyCleanup.targets(listing).last?.kind == .privateKeyOnly)
  }

  @Test func takesAnInstalledKeyBackWithItsKeyAndAPrivateKeyAloneWithoutTouchingTheHost() async throws {
    let keys = CleanupKeys()
    try keys.save(key, for: installed.id)
    try keys.save(key, for: keptOnly.id)
    let gone = Device.ID(rawValue: "gone")
    try keys.save(key, for: gone)
    let takeBacks = TakeBacks()
    let items = DeviceKeyCleanup.list([installed, keptOnly, untouched], keys: keys).items
    let results = await DeviceKeyCleanup.removeAll(
      items, keys: keys, takeBack: takingBack(keys, recording: takeBacks))
    let asked = await takeBacks.asked
    #expect(asked.count == 3)
    let byID = Dictionary(uniqueKeysWithValues: asked.map { ($0.device.id, $0) })
    #expect(byID[installed.id]?.key == key)
    #expect(byID[installed.id]?.device.authentication == .deviceKey)
    // A private key alone goes through the take-back as a password device, which takes out a line only with a key.
    #expect(byID[keptOnly.id]?.device.authentication == .password)
    #expect(byID[gone]?.device.authentication == .password)
    // A saved device's kept key goes with it, so its line can be taken out; one of a device no longer saved has no host.
    #expect(byID[keptOnly.id]?.key == key)
    #expect(byID[gone]?.key == nil)
    #expect(results.map(\.item.id) == [installed.id, keptOnly.id, gone])
    #expect(results.map(\.removed) == [true, true, true])
    #expect(try keys.storedDevices().isEmpty)
  }

  @Test func theHostsAreSpokenToSideBySideAndEachResultIsHandedOnAsItComes() async {
    let second = Device(name: "Rack", user: "me", host: "rack.local", authentication: .deviceKey)
    let items = [installed, second].map { DeviceKeyCleanup.Item(device: $0, kind: .installed) }
    let started = TakeBacks()
    let handed = TakeBacks()
    let results = await DeviceKeyCleanup.removeAll(
      items, keys: CleanupKeys(),
      takeBack: { device, key in
        await started.record(device, key)
        // The first host answers only once the second has answered: one after the other, this would never end.
        if device.id == self.installed.id { await eventually { await handed.asked.count == 1 } }
        return DeviceKeyRemoval.Outcome(line: .removed)
      },
      each: { result in await handed.record(result.item.device!, nil) })
    #expect(results.map(\.item.id) == [installed.id, second.id])
    #expect(await handed.asked.map(\.device.id) == [second.id, installed.id])
  }

  @Test func whatStaysIsReportedAndIsNotRemoved() async throws {
    let keys = CleanupKeys()
    try keys.save(key, for: keptOnly.id)
    keys.undeletable = [keptOnly.id]
    let items = DeviceKeyCleanup.list([installed, keptOnly], keys: keys).items
    let results = await DeviceKeyCleanup.removeAll(items, keys: keys) { device, _ in
      if device.authentication == .deviceKey {
        return DeviceKeyRemoval.Outcome(line: .leftOnHost(mark: "Octoboard on Phone", file: nil, detail: "unreachable"))
      }
      return await takingBack(keys)(device, nil)
    }
    #expect(results.map(\.removed) == [false, false])
    #expect(results[1].outcome == DeviceKeyRemoval.Outcome(line: .notInstalled, privateKeyLeft: "the keychain refused"))
  }

  @Test func anInstalledKeyTurnsOffItsDeviceOnlyWhileItStillNamesTheSameAccount() {
    let result = DeviceKeyCleanup.Result(
      item: .init(device: installed, kind: .installed),
      outcome: .init(line: .leftOnHost(mark: "m", file: nil, detail: "")))
    let off = DeviceKeyCleanup.turnedOff(after: result, latest: installed)
    #expect(off?.authentication == .password)
    #expect(off?.deviceKey == DeviceKeyRecord(declined: true))
    var moved = installed
    moved.host = "other.local"
    #expect(DeviceKeyCleanup.turnedOff(after: result, latest: moved) == nil)
    #expect(DeviceKeyCleanup.turnedOff(after: result, latest: nil) == nil)
    let alone = DeviceKeyCleanup.Result(
      item: .init(device: keptOnly, kind: .privateKeyOnly), outcome: .init(line: .notInstalled))
    #expect(DeviceKeyCleanup.turnedOff(after: alone, latest: keptOnly) == nil)
  }

  @Test func turningAKeyOffSignsInWithAPasswordAndAsksNoMore() {
    let off = Device(
      name: "Studio", user: "me", host: "studio.local", authentication: .deviceKey,
      deviceKey: DeviceKeyRecord(file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone")
    ).keyTurnedOff()
    #expect(off.authentication == .password)
    #expect(off.deviceKey == DeviceKeyRecord(declined: true))
    #expect(off.name == "Studio")
  }
}
