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
    let applied = repository(keys).applying(renamed, to: [installed])
    #expect(applied == [renamed])
    #expect(try keys.key(for: installed.id) != nil)
  }

  @Test func anotherAccountOrMachineForgetsTheKeyAndThePinnedHostKey() throws {
    let keys = MemoryKeys()
    try keys.save(Data([1]), for: installed.id)
    var declinedOnce = installed
    declinedOnce.deviceKey.declined = true
    var moved = declinedOnce
    moved.host = "other.local"
    let applied = try #require(repository(keys).applying(moved, to: [declinedOnce]).first)
    #expect(applied.authentication == .password)
    #expect(applied.fingerprint == nil)
    // The user's no stays; where the key was added does not.
    #expect(applied.deviceKey == DeviceKeyRecord(declined: true))
    #expect(try keys.key(for: installed.id) == nil)
    // A fingerprint given with the new address is kept.
    moved.fingerprint = "SHA256:other"
    #expect(repository().applying(moved, to: [installed]).first?.fingerprint == "SHA256:other")
  }

  @Test func removingADeviceDeletesItsKey() throws {
    let keys = MemoryKeys()
    try keys.save(Data([1]), for: installed.id)
    let other = Device(user: "you", host: "box")
    #expect(repository(keys).removing(installed.id, from: [installed, other]) == [other])
    #expect(try keys.key(for: installed.id) == nil)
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
