import Foundation
import Testing

@testable import OctoboardTransport

/// A key store whose deletes fail, as a locked keychain's would.
final class KeepingKeys: DeviceKeyStore, @unchecked Sendable {
  let held = MemoryKeys()
  struct Locked: Error {}
  func key(for device: Device.ID) throws -> Data? { try held.key(for: device) }
  func save(_ key: Data, for device: Device.ID) throws { try held.save(key, for: device) }
  func delete(for device: Device.ID) throws { throw Locked() }
  func storedDevices() throws -> [Device.ID] { try held.storedDevices() }
}

/// A key store that cannot be read, though a save or a delete would go through.
final class UnreadableKeys: DeviceKeyStore, @unchecked Sendable {
  let held = MemoryKeys()
  struct Locked: Error {}
  func key(for device: Device.ID) throws -> Data? { throw Locked() }
  func save(_ key: Data, for device: Device.ID) throws { try held.save(key, for: device) }
  func delete(for device: Device.ID) throws { try held.delete(for: device) }
  func storedDevices() throws -> [Device.ID] { throw Locked() }
}

/// A machine that answers the probe as POSIX and every key change with `change`.
private func keyHost(_ change: CommandResult) -> ScriptedHost {
  ScriptedHost(
    fingerprint: "SHA256:host",
    answer: { $0 == RemoteShell.probe ? CommandResult(status: 0, stdout: "", stderr: "") : change },
    channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: []) })
}

@Suite struct DeviceKeyRemovalTests {
  private let installed = Device(
    name: "Studio", user: "me", host: "studio.local", fingerprint: "SHA256:host", authentication: .deviceKey,
    deviceKey: DeviceKeyRecord(file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone"))

  private func takeBack(
    _ device: Device, key: Data? = Data(repeating: 1, count: 32), keys: any DeviceKeyStore = MemoryKeys(),
    connector: ScriptedConnector
  ) async -> DeviceKeyRemoval.Outcome {
    await DeviceKeyRemoval.takeBack(
      device, key: key, keys: keys, keyMaker: FakeKeyMaker(), connector: connector, deviceName: "Test Phone")
  }

  @Test func theLineIsTakenOutSignedInWithTheKeyAndThePrivateKeyDeleted() async throws {
    let host = keyHost(CommandResult(status: 0, stdout: "", stderr: ""))
    let connector = ScriptedConnector { _, _ in host }
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: installed.id)
    let outcome = await takeBack(installed, keys: keys, connector: connector)
    #expect(outcome == DeviceKeyRemoval.Outcome(line: .removed))
    #expect(connector.credentials == ["deviceKey"])
    #expect(host.commands.contains { $0.contains(#"LC_ALL=C grep -a -vF -- '\''PUBLICKEY'\''"#) })
    #expect(try keys.key(for: installed.id) == nil)
    #expect(!(await host.isConnected))
  }

  /// A wrong address was saved since: the key is taken back from where it was last known good.
  @Test func theLineIsTakenOutWhereTheKeyWasLastKnownGood() async {
    var moved = installed
    moved.host = "wrong.local"
    moved.port = 2222
    moved.deviceKey.target = installed.keyTarget
    let connector = ScriptedConnector { _, _ in keyHost(CommandResult(status: 0, stdout: "", stderr: "")) }
    #expect(await takeBack(moved, connector: connector) == DeviceKeyRemoval.Outcome(line: .removed))
    #expect(connector.targets.map(\.identity) == [installed.identity])
    guard case .pinned("SHA256:host")? = connector.attempts.first?.1 else { Issue.record("not pinned"); return }
  }

  @Test func aLineTheFileDoesNotHoldStaysOnTheHostNamedByItsMarkAndFile() async {
    let outcome = await takeBack(
      installed, connector: ScriptedConnector { _, _ in keyHost(CommandResult(status: 3, stdout: "", stderr: "")) })
    guard case .leftOnHost(let mark, let file, let detail) = outcome.line else { Issue.record("\(outcome)"); return }
    #expect(mark == "Octoboard on Test Phone")
    #expect(file == "~/.ssh/authorized_keys")
    #expect(detail.contains("holds no line"))
    #expect(outcome.privateKeyLeft == nil)
  }

  @Test func anUnreachableHostOrAMissingKeyLeavesTheLineAndStillDeletesThePrivateKey() async throws {
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: installed.id)
    let down = await takeBack(
      installed, keys: keys, connector: ScriptedConnector { _, _ in throw ConnectError.unreachable("down") })
    guard case .leftOnHost = down.line else { Issue.record("\(down)"); return }
    #expect(try keys.key(for: installed.id) == nil)
    var earlier = installed
    earlier.deviceKey = DeviceKeyRecord()
    let noKey = await takeBack(
      earlier, key: nil, connector: ScriptedConnector { _, _ in keyHost(.init(status: 0, stdout: "", stderr: "")) })
    // A line an earlier build added is named by this phone's mark, in no known file.
    let missing = "this app no longer holds the key to sign in with"
    #expect(noKey.line == .leftOnHost(mark: "Octoboard on Test Phone", file: nil, detail: missing))
  }

  @Test func aFileLeftIncompleteSaysWhereItsCopyIs() async {
    let outcome = await takeBack(
      installed,
      connector: ScriptedConnector { _, _ in
        keyHost(CommandResult(status: 4, stdout: "file-incomplete /tmp/octoboard-keys.x/before", stderr: "disk full"))
      })
    #expect(outcome.line == .fileIncomplete(copy: "/tmp/octoboard-keys.x/before", detail: "disk full"))
  }

  @Test func aKeyNeverAddedIsOnlyDeletedAndAKeychainThatKeepsItIsTold() async throws {
    var unadded = installed
    unadded.authentication = .password
    unadded.deviceKey = DeviceKeyRecord()
    // No host key pinned: there is no host the key could have been added to.
    unadded.fingerprint = nil
    let connector = ScriptedConnector { _, _ in keyHost(.init(status: 0, stdout: "", stderr: "")) }
    let keys = KeepingKeys()
    try keys.save(Data(repeating: 1, count: 32), for: unadded.id)
    let outcome = await takeBack(unadded, keys: keys, connector: connector)
    #expect(outcome.line == .notInstalled)
    #expect(outcome.privateKeyLeft != nil)
    #expect(connector.attempts.isEmpty)
  }

  /// A key kept for a device that no longer signs in with it, whose line may still be on the host.
  private var keptFor: Device {
    var device = installed
    device.authentication = .password
    device.deviceKey = DeviceKeyRecord(declined: true)
    return device
  }

  /// The phone was restored from a backup, say, which has the saved devices and not their keys.
  @Test func aRecordedLineWithoutItsKeyIsToldAndNotForgotten() async {
    var recorded = keptFor
    recorded.deviceKey.file = "~/.ssh/authorized_keys"
    recorded.deviceKey.mark = "Octoboard on Test Phone (3f9a12bc)"
    let connector = ScriptedConnector { _, _ in keyHost(CommandResult(status: 0, stdout: "", stderr: "")) }
    let outcome = await takeBack(recorded, key: nil, connector: connector)
    guard case .leftOnHost(let mark, let file, _) = outcome.line else { Issue.record("\(outcome)"); return }
    #expect(mark == recorded.deviceKey.mark)
    #expect(file == recorded.deviceKey.file)
    #expect(!outcome.leavesNothing)
    #expect(!outcome.privateKeyKept)
    #expect(connector.attempts.isEmpty)
  }

  @Test func aKeptKeySignsInToTakeItsLineOutBeforeItIsDeleted() async throws {
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: keptFor.id)
    let host = keyHost(CommandResult(status: 0, stdout: "", stderr: ""))
    let connector = ScriptedConnector { _, _ in host }
    let outcome = await takeBack(keptFor, keys: keys, connector: connector)
    #expect(outcome == DeviceKeyRemoval.Outcome(line: .removed))
    #expect(connector.credentials == ["deviceKey"])
    #expect(host.commands.contains { $0.contains(#"LC_ALL=C grep -a -vF -- '\''PUBLICKEY'\''"#) })
    #expect(try keys.key(for: keptFor.id) == nil)
  }

  @Test func aKeptKeyTheHostRefusesHasNoLineAndIsDeleted() async throws {
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: keptFor.id)
    let outcome = await takeBack(
      keptFor, keys: keys, connector: ScriptedConnector { _, _ in throw ConnectError.authenticationFailed("no") })
    #expect(outcome == DeviceKeyRemoval.Outcome(line: .notInstalled))
    #expect(outcome.leavesNothing)
    #expect(try keys.key(for: keptFor.id) == nil)
  }

  @Test func aKeptKeyThatSignsInButFindsNoLineSaysTheLineStaysAndIsDeleted() async throws {
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: keptFor.id)
    let outcome = await takeBack(
      keptFor, keys: keys,
      connector: ScriptedConnector { _, _ in keyHost(CommandResult(status: 3, stdout: "", stderr: "")) })
    guard case .leftOnHost(_, _, let detail) = outcome.line else { Issue.record("\(outcome)"); return }
    #expect(detail.contains("holds no line"))
    #expect(!outcome.privateKeyKept)
    #expect(outcome.privateKeyLeft == nil)
    #expect(try keys.key(for: keptFor.id) == nil)
  }

  @Test func aKeptKeyTheDeviceChangeAlreadyDeletedIsNotReportedAsKept() async {
    // The device was removed or moved: its key left the keychain before the take-back ran.
    let outcome = await takeBack(
      keptFor, keys: MemoryKeys(), connector: ScriptedConnector { _, _ in throw ConnectError.unreachable("down") })
    guard case .leftOnHost = outcome.line else { Issue.record("\(outcome)"); return }
    #expect(!outcome.privateKeyKept)
    #expect(outcome.privateKeyLeft == nil)
  }

  @Test func aLateTakeBackLeavesTheKeyANewAccountStoredInTheSameSlot() async throws {
    let keys = MemoryKeys()
    let newer = Data(repeating: 2, count: 32)
    try keys.save(newer, for: installed.id)
    let outcome = await takeBack(
      installed, key: Data(repeating: 1, count: 32), keys: keys,
      connector: ScriptedConnector { _, _ in keyHost(CommandResult(status: 0, stdout: "", stderr: "")) })
    #expect(outcome == DeviceKeyRemoval.Outcome(line: .removed))
    #expect(try keys.key(for: installed.id) == newer)
  }

  /// The slot may hold the key taken back or one made since: neither is deleted, and the key is not said to be gone.
  @Test(arguments: [true, false])
  func aKeychainThatCannotBeReadIsNotTakenAsHoldingNoKey(signsInWithTheKey: Bool) async throws {
    let device = signsInWithTheKey ? installed : keptFor
    let keys = UnreadableKeys()
    try keys.save(Data(repeating: 1, count: 32), for: device.id)
    let removed = await takeBack(
      device, keys: keys, connector: ScriptedConnector { _, _ in keyHost(.init(status: 0, stdout: "", stderr: "")) })
    #expect(removed.line == .removed)
    #expect(removed.privateKeyLeft != nil)
    #expect(!removed.leavesNothing)
    let down = await takeBack(
      device, keys: keys, connector: ScriptedConnector { _, _ in throw ConnectError.unreachable("down") })
    guard case .leftOnHost = down.line else { Issue.record("\(down)"); return }
    #expect(down.privateKeyLeft != nil)
    #expect(try keys.held.key(for: device.id) != nil)
  }

  @Test func aKeptKeyWhoseHostCannotBeReachedIsKeptForLater() async throws {
    let keys = MemoryKeys()
    try keys.save(Data(repeating: 1, count: 32), for: keptFor.id)
    let outcome = await takeBack(
      keptFor, keys: keys, connector: ScriptedConnector { _, _ in throw ConnectError.unreachable("down") })
    guard case .leftOnHost = outcome.line else { Issue.record("\(outcome)"); return }
    #expect(outcome.privateKeyKept)
    #expect(!outcome.leavesNothing)
    #expect(try keys.key(for: keptFor.id) != nil)
  }
}

@Suite struct DeviceRepositoryTests {
  private func repository(_ keys: any DeviceKeyStore = MemoryKeys()) -> DeviceRepository {
    DeviceRepository(
      file: FileManager.default.temporaryDirectory.appendingPathComponent("devices-\(UUID().uuidString).json"),
      keys: keys)
  }

  private let installed = Device(
    name: "Studio", user: "me", host: "studio.local", fingerprint: "SHA256:host", authentication: .deviceKey,
    deviceKey: DeviceKeyRecord(file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone"))

  @Test func anEditOfTheNameKeepsTheKeyAndTheFingerprint() throws {
    let keys = MemoryKeys()
    try keys.save(Data([1]), for: installed.id)
    var renamed = installed
    renamed.name = "Studio Mac"
    let repository = repository(keys)
    defer { try? FileManager.default.removeItem(at: repository.file) }
    #expect(try repository.save(renamed, in: [installed]) == [renamed])
    #expect(try repository.load() == [renamed])
    #expect(try keys.key(for: installed.id) != nil)
  }

  @Test func anotherAddressKeepsTheKeyThePinAndWhereTheKeyIs() throws {
    let keys = MemoryKeys()
    try keys.save(Data([1]), for: installed.id)
    let store = repository(keys)
    defer { try? FileManager.default.removeItem(at: store.file) }
    var moved = installed
    moved.host = "studio.tailnet"
    moved.port = 2222
    let applied = try #require(store.save(moved, in: [installed]).first)
    #expect(applied.authentication == .deviceKey)
    #expect(applied.fingerprint == installed.fingerprint)
    #expect(applied.deviceKey.file == installed.deviceKey.file)
    #expect(applied.deviceKey.mark == installed.deviceKey.mark)
    #expect(applied.keyTarget == installed.keyTarget)
    #expect(applied.keyIsForPinnedHost)
    #expect(try keys.key(for: installed.id) == Data([1]))
    #expect(try store.load() == [applied])
    // A second address no sign-in confirmed leaves the target where the key was last known good, and the way back
    // needs none.
    var again = applied
    again.host = "studio.wrong"
    let second = try #require(store.save(again, in: [applied]).first)
    #expect(second.keyTarget == installed.keyTarget)
    var back = second
    back.host = installed.host
    back.port = installed.port
    #expect(try store.save(back, in: [second]) == [installed])
  }

  @Test(arguments: [true, false])
  func anotherAccountOrHostKeyForgetsTheKeyButNeverThePinByItself(changesUser: Bool) throws {
    let keys = MemoryKeys()
    try keys.save(Data([1]), for: installed.id)
    var old = installed
    old.deviceKey.declined = true
    var changed = old
    if changesUser { changed.user = "other" } else { changed.fingerprint = nil }
    let store = repository(keys)
    defer { try? FileManager.default.removeItem(at: store.file) }
    let applied = try #require(store.save(changed, in: [old]).first)
    #expect(applied.authentication == .password)
    #expect(applied.fingerprint == changed.fingerprint)
    // The user's no stays; where the key was added does not.
    #expect(applied.deviceKey == DeviceKeyRecord(declined: true))
    #expect(try keys.key(for: installed.id) == nil)
  }

  @Test func whereTheKeyIsIsReadFromAnEarlierBuildsFile() throws {
    let earlier =
      #"{"id":"d","name":"","user":"me","host":"h","port":22,"authentication":"deviceKey","fingerprint":"SHA256:a","#
      + #""deviceKey":{"declined":false,"file":"f","mark":"m"}}"#
    let device = try JSONDecoder().decode(Device.self, from: Data(earlier.utf8))
    #expect(device.deviceKey.target == nil)
    #expect(device.keyTarget == DeviceKeyTarget(user: "me", host: "h", port: 22, fingerprint: "SHA256:a"))
    // One whose pin an earlier build cleared while keeping the key: a host key pinned later is not the key's.
    let unpinned = earlier.replacingOccurrences(of: #""fingerprint":"SHA256:a","#, with: "")
    var cleared = try JSONDecoder().decode(Device.self, from: Data(unpinned.utf8))
    cleared.fingerprint = "SHA256:b"
    #expect(!cleared.keyIsForPinnedHost)
  }

  @Test func anotherAccountSignsInAsTheDeviceDidBeforeItsKey() throws {
    var added = installed
    added.deviceKey = DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone", previousAuthentication: .password)
    var moved = added
    moved.user = "other"
    let applied = try #require(repository().applying(moved, to: [added]).first)
    #expect(applied.authentication == added.authenticationWithoutDeviceKey)
    #expect(applied.deviceKey == DeviceKeyRecord())
  }

  @Test func aKeyTurnedOffGoesBackToHowTheDeviceSignedInBefore() {
    var added = installed
    added.deviceKey = DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone", previousAuthentication: .password)
    let off = added.keyTurnedOff()
    #expect(off.authentication == .password)
    #expect(off.deviceKey == DeviceKeyRecord(declined: true))
    // A key an earlier build added has nothing recorded, and goes back to a password.
    #expect(installed.deviceKey.previousAuthentication == nil)
    #expect(installed.keyTurnedOff().authentication == .password)
    // A device without its key signs in as it does; the key itself is never what it goes back to.
    let plain = Device(user: "me", host: "h")
    #expect(plain.authenticationWithoutDeviceKey == .password)
    #expect(DeviceKeyRecord(previousAuthentication: .deviceKey).previousAuthentication == nil)
  }

  @Test func howTheDeviceSignedInBeforeIsSavedAsTheMethodAlone() throws {
    var added = installed
    added.deviceKey = DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Phone", previousAuthentication: .password)
    let written = try JSONSerialization.jsonObject(with: JSONEncoder().encode(added.deviceKey)) as? [String: Any]
    #expect(written?["previousAuthentication"] as? String == "password")
    let encoded = try JSONEncoder().encode(added.deviceKey)
    #expect(try JSONDecoder().decode(DeviceKeyRecord.self, from: encoded) == added.deviceKey)
    // A record an earlier build wrote has none, and a method this build does not know reads as none.
    let earlier = #"{"declined":false,"file":"~/.ssh/authorized_keys","mark":"m"}"#
    #expect(try JSONDecoder().decode(DeviceKeyRecord.self, from: Data(earlier.utf8)).previousAuthentication == nil)
    let later = #"{"declined":false,"file":"f","mark":"m","previousAuthentication":"somethingNew"}"#
    let read = try JSONDecoder().decode(DeviceKeyRecord.self, from: Data(later.utf8))
    #expect(read == DeviceKeyRecord(file: "f", mark: "m"))
  }

  @Test func removingADeviceDeletesItsKey() throws {
    let keys = MemoryKeys()
    try keys.save(Data([1]), for: installed.id)
    let other = Device(user: "you", host: "box")
    let repository = repository(keys)
    defer { try? FileManager.default.removeItem(at: repository.file) }
    #expect(try repository.remove(installed.id, from: [installed, other]) == [other])
    #expect(try repository.load() == [other])
    #expect(try keys.key(for: installed.id) == nil)
  }

  @Test func aKeyIsKeptWhereTheListCannotBeSaved() throws {
    let keys = MemoryKeys()
    try keys.save(Data([1]), for: installed.id)
    let store = repository(keys)
    // A directory in the file's place, which no save can replace.
    try FileManager.default.createDirectory(
      at: store.file.appendingPathComponent("taken"), withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: store.file) }
    var moved = installed
    moved.user = "other"
    #expect(throws: (any Error).self) { try store.save(moved, in: [installed]) }
    #expect(throws: (any Error).self) { try store.remove(installed.id, from: [installed]) }
    #expect(try keys.key(for: installed.id) == Data([1]))
  }

  @Test func onlyAMissingFileHasNoDevices() throws {
    let repository = repository()
    #expect(try repository.load() == [])
    defer { try? FileManager.default.removeItem(at: repository.file) }
    let valid = #"{"id":"d","name":"","user":"me","host":"h","port":22,"authentication":"password"}"#
    let unknown = #"{"id":"e","name":"","user":"me","host":"h","port":22,"authentication":"somethingNew"}"#
    // Empty, cut short, another format, and one device of two this build does not know: none reads as fewer devices.
    for content in ["", #"{"devices":["#, "{}", #"{"devices":[\#(valid),\#(unknown)]}"#] {
      try Data(content.utf8).write(to: repository.file)
      #expect(throws: DecodingError.self) { try repository.load() }
    }
    try repository.save([installed])
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: repository.file.path)
    #expect(throws: CocoaError.self) { try repository.load() }
  }

  @Test func writesVersionOneAndRejectsUnsupportedDeviceLists() throws {
    let repository = repository()
    defer { try? FileManager.default.removeItem(at: repository.file) }
    try repository.save([installed])
    let object = try JSONSerialization.jsonObject(with: Data(contentsOf: repository.file)) as? [String: Any]
    #expect(object?["version"] as? Int == 1)
    for version in ["2", "0", "null", #""1""#] {
      let data = Data(#"{"version":\#(version),"devices":[]}"#.utf8)
      try data.write(to: repository.file)
      #expect(throws: DecodingError.self) { try repository.load() }
      #expect(try Data(contentsOf: repository.file) == data)
    }
  }

  @Test func aFileAnEarlierBuildWroteHasNoKeyRecord() throws {
    let repository = repository()
    try repository.save([installed])
    #expect(try repository.load() == [installed])
    let earlier = #"{"devices":[{"id":"d","name":"","user":"me","host":"h","port":22,"authentication":"password"}]}"#
    try Data(earlier.utf8).write(to: repository.file)
    #expect(try repository.load().first?.deviceKey == DeviceKeyRecord())
    try? FileManager.default.removeItem(at: repository.file)
  }
}
