import Foundation
import OctoboardTestSupport
import Testing

@testable import OctoboardTransport

/// A made-up server: its host key, one account and that account's authorized keys, which it signs a key in by and
/// which the app's own commands change.
private final class Server: @unchecked Sendable {
  let fingerprint: String
  let user = "me"
  private let lock = NSLock()
  private var held: [String]
  /// What adding a line ends with, and whether the line is written all the same.
  var addition: (status: Int, writes: Bool) = (0, true)
  /// What taking a line out ends with; the line is taken out where it is 0.
  var removal = 0
  /// Awaited before a line is added.
  var beforeAdding: (@Sendable () async -> Void)?
  /// What the next changes answer in place of being made, in order; the last goes on.
  var answers: [CommandResult] = []
  /// The changes sent, made or not.
  private(set) var additions = 0
  private(set) var removals = 0

  init(fingerprint: String = "SHA256:host", lines: [String]) {
    self.fingerprint = fingerprint
    held = lines
  }

  var lines: [String] { lock.withLock { held } }

  func accepts(_ publicKey: String) -> Bool { lines.contains { $0.hasPrefix(publicKey + " ") } }

  func session() -> ScriptedHost {
    let host = ScriptedHost(
      fingerprint: fingerprint, answer: { [self] in answer($0) },
      channel: { _ in ScriptedChannel(acceptedKey: ownerKey, frames: [hello]) })
    host.gate = { [self] command in
      if command.contains("' >>") { await beforeAdding?() }
    }
    return host
  }

  private func answer(_ command: String) -> CommandResult {
    func ended(_ status: Int) -> CommandResult { CommandResult(status: status, stdout: "", stderr: "") }
    if command == RemoteShell.probe { return ended(0) }
    guard command.hasPrefix("sh -c '") else { return address() }
    let script = command.replacingOccurrences(of: #"'\''"#, with: "'")
    func between(_ from: String, _ to: String) -> String? {
      guard let start = script.range(of: from),
        let end = script.range(of: to, range: start.upperBound..<script.endIndex)
      else { return nil }
      return String(script[start.upperBound..<end.lowerBound])
    }
    guard let body = between("grep -a -qF -- '", "'") else { return ended(1) }
    return lock.withLock {
      let adds = script.contains("' >>")
      if adds { additions += 1 } else { removals += 1 }
      if let answer = answers.first {
        if answers.count > 1 { answers.removeFirst() }
        if answer != .done { return answer }
      }
      if let line = between(#"printf '%s\n' '"#, "' >>") {
        if addition.writes, !held.contains(where: { $0.contains(body) }) { held.append(line) }
        return ended(addition.status)
      }
      guard held.contains(where: { $0.contains(body) }) else { return ended(3) }
      if removal == 0 { held.removeAll { $0.contains(body) } }
      return ended(removal)
    }
  }
}

extension CommandResult {
  /// The change is made.
  fileprivate static let done = CommandResult(status: 0, stdout: "", stderr: "")
  /// Another change keeps it out.
  fileprivate static let locked = CommandResult(status: 5, stdout: "file-locked", stderr: "")
}

/// Makes a different key each time, and names each key's public half by its first byte.
private final class CountingKeyMaker: DeviceKeyMaker, @unchecked Sendable {
  private let lock = NSLock()
  private var made: UInt8 = 1
  func makeKey() -> Data {
    lock.withLock {
      made += 1
      return Data(repeating: made, count: 32)
    }
  }
  func publicKey(of key: Data) throws -> String { "ssh-ed25519 KEY-\(key.first ?? 0)-" }
}

/// Reaches the servers by the address each device names, and records what each received past the key exchange.
private final class Network: RemoteHostConnector, @unchecked Sendable {
  private let lock = NSLock()
  private var servers: [String: Server]
  private let keyMaker: any DeviceKeyMaker
  /// The addresses connected to, reachable or not, in order.
  private(set) var contacted: [String] = []
  /// The credentials received, as `user@address key` lines, in order.
  private(set) var received: [String] = []
  private(set) var policies: [HostKeyPolicy] = []

  init(_ servers: [String: Server], keyMaker: any DeviceKeyMaker) {
    self.servers = servers
    self.keyMaker = keyMaker
  }

  func put(_ server: Server?, at address: String) { lock.withLock { servers[address] = server } }

  func connect(to device: Device, credential: Credential, hostKey: HostKeyPolicy) async throws -> any RemoteHost {
    let server = lock.withLock {
      contacted.append(device.host)
      policies.append(hostKey)
      return servers[device.host]
    }
    guard let server else { throw ConnectError.unreachable("no route to \(device.host)") }
    switch hostKey {
    case .confirmFirst: throw ConnectError.hostKeyUnknown(server.fingerprint)
    case .pinned(let expected):
      guard expected == server.fingerprint else {
        throw ConnectError.hostKeyMismatch(expected: expected, actual: server.fingerprint)
      }
    }
    let sent: String
    let accepted: Bool
    switch credential {
    case .deviceKey(let key):
      let publicKey = try keyMaker.publicKey(of: key)
      sent = publicKey
      accepted = server.accepts(publicKey)
    case .password(let password):
      sent = "password"
      accepted = password == "secret"
    case .privateKeyText:
      sent = "privateKeyText"
      accepted = false
    }
    lock.withLock { received.append("\(device.user)@\(device.host) \(sent)") }
    guard accepted, device.user == server.user else { throw ConnectError.authenticationFailed("refused") }
    return server.session()
  }
}

/// The saved devices, as a link asks for them.
private final class SavedList: @unchecked Sendable {
  private let lock = NSLock()
  private var devices: [Device.ID: Device] = [:]
  subscript(id: Device.ID) -> Device? {
    get { lock.withLock { devices[id] } }
    set { lock.withLock { devices[id] = newValue } }
  }
}

private final class Ends: @unchecked Sendable {
  private let lock = NSLock()
  private var held: [BorrowingEnd] = []
  func record(_ end: BorrowingEnd) { lock.withLock { held.append(end) } }
  var all: [BorrowingEnd] { lock.withLock { held } }
}

private final class Locks: @unchecked Sendable {
  private let lock = NSLock()
  private var held: [KeyFileLock] = []
  func record(_ told: KeyFileLock) { lock.withLock { held.append(told) } }
  var all: [KeyFileLock] { lock.withLock { held } }
}

@Sendable private func isStopped(_ state: LinkState) -> Bool {
  if case .stopped = state { return true }
  return false
}

/// A new device's first sign-in with the key of a saved one. `studio` was added on the home network, whose address no
/// longer answers; `away` is the same machine at another address.
@Suite(.timeLimit(.minutes(1))) private struct BorrowedKeyTests {
  let own = ["# written by hand", "ssh-rsa OTHER work", "ssh-ed25519 LAPTOP laptop"]
  let studioLine = "ssh-ed25519 KEY-1- Octoboard on Test Phone"
  let studioKey = Data(repeating: 1, count: 32)
  let studio = Device(
    name: "Studio", user: "me", host: "studio.lan", fingerprint: "SHA256:host", authentication: .deviceKey,
    deviceKey: DeviceKeyRecord(
      file: "~/.ssh/authorized_keys", mark: "Octoboard on Test Phone", previousAuthentication: .password,
      accepted: DeviceKeyTarget(user: "me", host: "studio.lan", port: 22, fingerprint: "SHA256:host")))
  let away = Device(
    id: .init(rawValue: "3f9a12bc-0000"), name: "Studio away", user: "me", host: "studio.tailnet")

  let server: Server
  let keyMaker = CountingKeyMaker()
  let network: Network
  let keys = MemoryKeys()
  let saved = SavedList()
  let prompter = ScriptedPrompter()
  let changes = Changes()
  let ends = Ends()
  let locks = Locks()
  let loans = EndedLoans()
  private let folder = "~/.ssh/authorized_keys.octoboard-lock"

  init() throws {
    server = Server(lines: own + [studioLine])
    network = Network(["studio.tailnet": server], keyMaker: keyMaker)
    try keys.save(studioKey, for: studio.id)
    saved[studio.id] = studio
  }

  private var awayLine: String { "ssh-ed25519 KEY-2- Octoboard on Test Phone (3f9a12bc)" }

  private func link(
    _ device: Device, borrowing: BorrowedKey? = nil, lockPause: Duration = .milliseconds(1)
  ) -> ManagedDaemonLink {
    var environment = ManagedDaemonLink.Environment(
      connector: network, keys: keys, keyMaker: keyMaker, prompter: prompter, deviceName: "Test Phone",
      appName: "Octoboard", deviceChanged: { [changes] _, changed in changes.record(changed) })
    environment.savedDevice = { [saved] in saved[$0] }
    environment.borrowingEnded = { [ends] _, end in ends.record(end) }
    environment.sleep = { _ in try? await Task.sleep(for: .seconds(3600)) }
    environment.lockPause = lockPause
    environment.endedLoans = loans
    environment.keyFileLocked = { [locks] _, lock in locks.record(lock) }
    return ManagedDaemonLink(device: device, borrowing: borrowing, environment: environment)
  }

  private func borrower(lockPause: Duration = .milliseconds(1)) throws -> ManagedDaemonLink {
    let lent = try #require(studio.lendableKey)
    return link(away, borrowing: lent, lockPause: lockPause)
  }

  /// Nothing of the lender changed: its line, its private key and its record.
  private func expectStudioUntouched() throws {
    #expect(server.lines.contains(studioLine))
    #expect(try keys.key(for: studio.id) == studioKey)
    #expect(!changes.devices.contains { $0.id == studio.id })
  }

  private func stopped(_ link: ManagedDaemonLink) async throws -> LinkFailure? {
    guard case .stopped(let failure) = try await reach(link, isStopped) else { return nil }
    return failure
  }

  // MARK: - The first connection

  @Test func theNewAddressIsReachedWhileTheOldOneIsOffAndTheDeviceGetsAKeyOfItsOwn() async throws {
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    // The lender's address is never tried, and its key goes only to its pinned host key.
    #expect(Set(network.contacted) == ["studio.tailnet"])
    #expect(
      network.policies.allSatisfy {
        if case .pinned("SHA256:host") = $0 { true } else { false }
      })
    #expect(
      network.received == ["me@studio.tailnet ssh-ed25519 KEY-1-", "me@studio.tailnet ssh-ed25519 KEY-2-"])
    #expect(prompter.asked == ["deviceKey:~/.ssh/authorized_keys:Octoboard on Test Phone (3f9a12bc)"])
    #expect(server.lines == own + [studioLine, awayLine])
    #expect(try keys.key(for: away.id) == Data(repeating: 2, count: 32))
    try expectStudioUntouched()
    #expect(ends.all == [.over])

    let added = try #require(changes.last)
    #expect(added.authentication == .deviceKey)
    #expect(added.fingerprint == "SHA256:host")
    #expect(added.authenticationWithoutDeviceKey == .password)
    // What is saved of the new device says nothing of the one that lent its key.
    let written = String(decoding: try JSONEncoder().encode(added), as: UTF8.self)
    #expect(!written.contains(studio.id.rawValue))
    #expect(!written.contains("KEY-1-"))
    link.disconnect()

    // Later connections use the new device's own key alone, with nothing asked, the lender gone or not.
    saved[studio.id] = nil
    try keys.delete(for: studio.id)
    let later = self.link(added)
    later.connect()
    _ = try await reach(later, isConnected)
    #expect(network.received.last == "me@studio.tailnet ssh-ed25519 KEY-2-")
    #expect(network.received.count == 3)
    #expect(prompter.asked.count == 1)
    later.disconnect()
  }

  @Test func aLenderWhoseNewAddressIsNotConfirmedLendsForTheAccountItsKeyWasLastAcceptedFor() throws {
    var moved = studio
    moved.host = "typo.invalid"
    moved.deviceKey.target = studio.keyTarget
    #expect(moved.lendableKey == studio.lendableKey)
    // A host key pinned since is not the one its key was accepted with.
    moved.fingerprint = "SHA256:other"
    #expect(moved.lendableKey == nil)
    var plain = studio
    plain.authentication = .password
    #expect(plain.lendableKey == nil)
  }

  /// An earlier build recorded no sign-in with the key, and allowed the account's pinned host key to be cleared.
  @Test func aKeyNotKnownToHaveBeenAcceptedIsNotLent() throws {
    var earlier = studio
    earlier.deviceKey.accepted = nil
    #expect(earlier.lendableKey == nil)
    // An edit records where the key was, not that it was accepted there.
    var edited = earlier
    edited.host = "studio.tailnet"
    let repository = DeviceRepository(
      file: FileManager.default.temporaryDirectory.appendingPathComponent("devices-\(UUID().uuidString).json"),
      keys: keys)
    let applied = try #require(repository.applying(edited, to: [earlier]).first)
    #expect(applied.deviceKey.target == earlier.keyTarget)
    #expect(applied.lendableKey == nil)
    for change: (inout Device) -> Void in [
      { $0.fingerprint = nil }, { $0.deviceKey.accepted?.fingerprint = nil },
      { $0.deviceKey.accepted?.fingerprint = "SHA256:other" }, { $0.deviceKey.accepted?.user = "root" },
    ] {
      var device = studio
      change(&device)
      #expect(device.lendableKey == nil)
    }
    let read = try JSONDecoder().decode(Device.self, from: JSONEncoder().encode(studio))
    #expect(read.lendableKey == studio.lendableKey)
  }

  @Test func aKeyIsLentOnceASignInWithItSucceededAndNotAfterOneWithThePassword() async throws {
    var earlier = studio
    earlier.deviceKey.accepted = nil
    network.put(server, at: "studio.lan")
    let signedIn = link(earlier)
    signedIn.connect()
    _ = try await reach(signedIn, isConnected)
    signedIn.disconnect()
    #expect(network.received == ["me@studio.lan ssh-ed25519 KEY-1-"])
    #expect(changes.devices == [studio])

    // The host does not accept the key any more, and the password signs in instead.
    network.put(Server(lines: own), at: "studio.lan")
    prompter.keyAnswer = .some(nil)
    let fallenBack = link(earlier)
    fallenBack.connect()
    _ = try await reach(fallenBack, isConnected)
    fallenBack.disconnect()
    #expect(network.received.last == "me@studio.lan password")
    #expect(!changes.devices.dropFirst().contains { $0.lendableKey != nil })
  }

  // MARK: - Two keys, taken back one at a time

  private func bothAdded() async throws -> Device {
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    link.disconnect()
    network.put(server, at: "studio.lan")
    return try #require(changes.last)
  }

  private func takeBack(_ device: Device) async throws -> DeviceKeyRemoval.Outcome {
    await DeviceKeyRemoval.takeBack(
      device, key: try keys.key(for: device.id), keys: keys, keyMaker: keyMaker, connector: network,
      deviceName: "Test Phone", lockPause: .milliseconds(1))
  }

  @Test func takingTheLendersKeyBackLeavesTheNewDevices() async throws {
    let added = try await bothAdded()
    #expect(try await takeBack(studio) == DeviceKeyRemoval.Outcome(line: .removed))
    #expect(server.lines == own + [awayLine])
    #expect(try keys.key(for: studio.id) == nil)
    #expect(try keys.key(for: added.id) != nil)
    let later = link(added)
    later.connect()
    _ = try await reach(later, isConnected)
    #expect(network.received.last == "me@studio.tailnet ssh-ed25519 KEY-2-")
    later.disconnect()
  }

  @Test func takingTheNewDevicesKeyBackLeavesTheLenders() async throws {
    let added = try await bothAdded()
    #expect(try await takeBack(added) == DeviceKeyRemoval.Outcome(line: .removed))
    #expect(server.lines == own + [studioLine])
    #expect(try keys.key(for: added.id) == nil)
    try expectStudioUntouched()
    let later = link(studio)
    later.connect()
    _ = try await reach(later, isConnected)
    #expect(network.received.last == "me@studio.lan ssh-ed25519 KEY-1-")
    later.disconnect()
  }

  // MARK: - Refused before anything is sent

  @Test func anotherMachineAtTheNewAddressReceivesNothing() async throws {
    let other = Server(fingerprint: "SHA256:other", lines: own + [studioLine])
    network.put(other, at: "studio.tailnet")
    let link = try borrower()
    link.connect()
    #expect(
      try await stopped(link)
        == .borrowedKey(.otherHost(expected: "SHA256:host", actual: "SHA256:other"), lender: "Studio"))
    #expect(network.received.isEmpty)
    #expect(prompter.asked.isEmpty)
    #expect(other.lines == own + [studioLine])
    #expect(try keys.storedDevices() == [studio.id])
    #expect(changes.devices.isEmpty)
    #expect(ends.all == [.over])
    try expectStudioUntouched()

    // Trying again signs in as the device is saved to, with that host's key confirmed first.
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.prefix(2) == ["password", "hostKey:SHA256:other"])
    #expect(!network.received.contains { $0.contains("KEY-1-") })
    link.disconnect()
  }

  @Test func anotherAccountOrAnotherPinnedHostKeyIsNotEvenContacted() async throws {
    let lent = try #require(studio.lendableKey)
    var otherAccount = away
    otherAccount.user = "root"
    #expect(lent.misfit(for: otherAccount) == .account)
    // A device of its own: one device has one loan at most.
    let otherHost = Device(
      id: .init(rawValue: "other-host"), name: away.name, user: away.user, host: away.host,
      fingerprint: "SHA256:other")
    #expect(lent.misfit(for: otherHost) == .hostKey)
    for device in [otherAccount, otherHost] {
      let link = link(device, borrowing: lent)
      link.connect()
      guard case .borrowedKey? = try await stopped(link) else { Issue.record("\(await link.state)"); continue }
    }
    #expect(network.contacted.isEmpty)
    #expect(server.lines == own + [studioLine])
    try expectStudioUntouched()
  }

  @Test(arguments: ["removed", "turned off", "moved to another account", "without its key"])
  func aLenderThatNoLongerLendsIsNotUsed(change: String) async throws {
    let link = try borrower()
    switch change {
    case "removed": saved[studio.id] = nil
    case "turned off": saved[studio.id] = studio.keyTurnedOff()
    case "without its key": try keys.delete(for: studio.id)
    default: saved[studio.id]?.user = "other"
    }
    link.connect()
    #expect(try await stopped(link) == .borrowedKey(.lenderChanged, lender: "Studio"))
    #expect(network.contacted.isEmpty)
    #expect(ends.all == [.over])
  }

  @Test func aKeyTheHostRefusesIsSentOnce() async throws {
    let empty = Server(lines: own)
    network.put(empty, at: "studio.tailnet")
    let link = try borrower()
    link.connect()
    #expect(try await stopped(link) == .borrowedKey(.refused(detail: "refused"), lender: "Studio"))
    prompter.keyAnswer = .some(nil)
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(
      network.received == ["me@studio.tailnet ssh-ed25519 KEY-1-", "me@studio.tailnet password"])
    #expect(empty.lines == own)
    link.disconnect()
  }

  // MARK: - Retries, cancelling and the user's answer

  @Test func anAddressThatDoesNotAnswerIsTriedAgainOnlyByTheUser() async throws {
    network.put(nil, at: "studio.tailnet")
    let link = try borrower()
    link.connect()
    guard case .unreachable? = try await stopped(link) else { Issue.record("\(await link.state)"); return }
    #expect(network.contacted == ["studio.tailnet"])
    #expect(ends.all.isEmpty)
    network.put(server, at: "studio.tailnet")
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked == ["deviceKey:~/.ssh/authorized_keys:Octoboard on Test Phone (3f9a12bc)"])
    #expect(server.lines == own + [studioLine, awayLine])
    link.disconnect()
  }

  @Test func cancellingAtTheQuestionAddsNothingAndEndsTheLoan() async throws {
    let gate = Gate()
    prompter.beforeKeyAnswer = { await gate.wait() }
    let link = try borrower()
    link.connect()
    await eventually { gate.isWaiting }
    link.disconnect()
    await eventually { await link.state == .disconnected }
    gate.open()
    #expect(server.lines == own + [studioLine])
    #expect(try keys.storedDevices() == [studio.id])
    try expectStudioUntouched()

    prompter.keyAnswer = .some(nil)
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(prompter.asked.contains("password"))
    #expect(network.received.filter { $0.contains("KEY-1-") }.count == 1)
    link.disconnect()
  }

  @Test func cancellingWhileTheKeyIsAddedTakesOutTheNewLineAlone() async throws {
    let gate = Gate()
    server.beforeAdding = { await gate.wait() }
    let link = try borrower()
    link.connect()
    await eventually { gate.isWaiting }
    link.disconnect()
    gate.open()
    await eventually { (try? keys.key(for: away.id)) == nil }
    #expect(server.lines == own + [studioLine])
    #expect(!changes.devices.contains { $0.authentication == .deviceKey })
    try expectStudioUntouched()
  }

  @Test func aLenderRemovedWhileTheQuestionIsOpenAddsNothing() async throws {
    prompter.beforeKeyAnswer = { [saved, studio] in saved[studio.id] = nil }
    let link = try borrower()
    link.connect()
    #expect(try await stopped(link) == .borrowedKey(.lenderChanged, lender: "Studio"))
    #expect(server.lines == own + [studioLine])
    #expect(try keys.storedDevices() == [studio.id])
  }

  @Test func aNoAddsNothingAndTheNextConnectionAsksForThePassword() async throws {
    prompter.addsKey = false
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(ends.all == [.over])
    #expect(server.lines == own + [studioLine])
    #expect(try keys.storedDevices() == [studio.id])
    let declined = try #require(changes.last)
    #expect(declined.authentication == .password)
    #expect(declined.deviceKey == DeviceKeyRecord(declined: true))
    link.disconnect()
    let later = self.link(declined)
    later.connect()
    _ = try await reach(later, isConnected)
    #expect(network.received.last == "me@studio.tailnet password")
    try expectStudioUntouched()
    later.disconnect()
  }

  @Test func aQuestionLeftUnansweredIsToldAndRememberedAsNothing() async throws {
    prompter.keyAnswer = .some(nil)
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(ends.all == [.keyNotAdded(lineMayRemain: false)])
    #expect(server.lines == own + [studioLine])
    #expect(changes.last?.deviceKey == DeviceKeyRecord())
    link.disconnect()
  }

  /// The device was given another address as its loan ended, before the app learned of the end.
  @Test func aLoanThatEndedIsNotUsedByTheLinkThatTakesOver() async throws {
    prompter.keyAnswer = .some(nil)
    let first = try borrower()
    first.connect()
    _ = try await reach(first, isConnected)
    first.disconnect()
    let second = try borrower()
    second.connect()
    _ = try await reach(second, isConnected)
    #expect(network.received.filter { $0.contains("KEY-1-") }.count == 1)
    #expect(network.received.last == "me@studio.tailnet password")
    try expectStudioUntouched()
    second.disconnect()
  }

  // MARK: - A key that could not be added

  @Test func aLineThatMayRemainIsToldThoughTheLenderIsGoneToo() async throws {
    server.beforeAdding = { [network, saved, studio] in
      network.put(nil, at: "studio.tailnet")
      saved[studio.id] = nil
    }
    server.removal = 1
    let link = try borrower()
    link.connect()
    #expect(try await stopped(link) == .borrowedKey(.lenderChanged, lender: "Studio"))
    #expect(ends.all == [.keyNotAdded(lineMayRemain: true)])
    #expect(changes.last?.deviceKey.mark == "Octoboard on Test Phone (3f9a12bc)")
    #expect(try keys.key(for: away.id) != nil)
  }

  @Test func aHostThatRefusesTheLineIsToldAndLeavesNoKey() async throws {
    server.addition = (1, false)
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(ends.all == [.keyNotAdded(lineMayRemain: false)])
    #expect(server.lines == own + [studioLine])
    #expect(try keys.storedDevices() == [studio.id])
    #expect(changes.last?.authentication == .password)
    try expectStudioUntouched()
    link.disconnect()
  }

  @Test func aLineThatCannotBeTakenOutAgainKeepsItsKeyAndIsNamedUntilItIs() async throws {
    // The line is written, a sign-in with it is not accepted, and taking it out fails.
    server.beforeAdding = { [network] in network.put(nil, at: "studio.tailnet") }
    server.removal = 1
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(ends.all == [.keyNotAdded(lineMayRemain: true)])
    #expect(try keys.key(for: away.id) != nil)
    let left = try #require(changes.last)
    #expect(left.authentication == .password)
    #expect(left.mayHaveKeyLine)
    #expect(left.deviceKey.mark == "Octoboard on Test Phone (3f9a12bc)")
    #expect(server.lines == own + [studioLine, awayLine])
    try expectStudioUntouched()
    link.disconnect()

    // Said no to at the next password sign-in, the line and the key go, and nothing names them any more.
    server.beforeAdding = nil
    server.removal = 0
    network.put(server, at: "studio.tailnet")
    prompter.addsKey = false
    let later = self.link(left)
    later.connect()
    _ = try await reach(later, isConnected)
    #expect(server.lines == own + [studioLine])
    #expect(try keys.storedDevices() == [studio.id])
    #expect(changes.last?.deviceKey == DeviceKeyRecord(declined: true))
    later.disconnect()
  }
}

/// Another change to the host's authorized keys at the same time.
extension BorrowedKeyTests {
  @Test func anAddKeptOutIsMadeAgainUntilItIsLetIn() async throws {
    server.answers = [.locked, .locked, .done]
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(server.additions == 3)
    #expect(server.lines == own + [studioLine, awayLine])
    #expect(ends.all == [.over])
    link.disconnect()
  }

  @Test func anAddKeptOutThroughoutWritesNothingAndIsTold() async throws {
    server.answers = [.locked]
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(server.additions == AuthorizedKeys.lockAttempts)
    #expect(server.removals == 0)
    #expect(server.lines == own + [studioLine])
    #expect(try keys.storedDevices() == [studio.id])
    #expect(ends.all == [.keyNotAdded(lineMayRemain: false, lock: KeyFileLock(folder: folder))])
    #expect(locks.all.isEmpty)
    link.disconnect()

    // After a password sign-in there is no loan whose end tells of it.
    prompter.addsKey = true
    let plain = self.link(try #require(changes.last))
    plain.connect()
    _ = try await reach(plain, isConnected)
    #expect(locks.all == [KeyFileLock(folder: folder)])
    #expect(server.lines == own + [studioLine])
    plain.disconnect()
  }

  @Test func aDisconnectWhileAnotherChangeKeepsTheAddOutSendsNoOther() async throws {
    server.answers = [.locked, .done]
    let link = try borrower(lockPause: .seconds(3600))
    link.connect()
    await eventually { server.additions == 1 }
    link.disconnect()
    await eventually { (try? keys.key(for: away.id)) == nil }
    #expect(server.additions == 1)
    #expect(server.removals == 0)
    #expect(server.lines == own + [studioLine])
    try expectStudioUntouched()
  }

  /// Only the whole answer with its own status says that nothing was written.
  @Test(arguments: [
    CommandResult(status: 1, stdout: "file-locked", stderr: ""),
    CommandResult(status: 0, stdout: "file-locked", stderr: ""),
    CommandResult(status: nil, stdout: "file-locked", stderr: ""), CommandResult(status: 5, stdout: "", stderr: ""),
    CommandResult(status: 5, stdout: "Welcome\nfile-locked", stderr: ""),
    CommandResult(status: 5, stdout: "file-locked\n", stderr: ""),
    CommandResult(status: 5, stdout: "", stderr: "file-locked"),
  ])
  func anyOtherEndIsNotMadeAgain(answer: CommandResult) async throws {
    #expect(AuthorizedKeys.failure(of: .remove(body: "A"), answer).map { $0 != .locked } == true)
    server.answers = [answer, .done]
    let link = try borrower()
    link.connect()
    _ = try await reach(link, isConnected)
    #expect(server.additions == 1)
    // With no status the line may be there, so it is taken out again.
    #expect(server.removals == (answer.status == nil ? 1 : 0))
    #expect(server.lines == own + [studioLine])
    #expect(try keys.storedDevices() == [studio.id])
    #expect(ends.all == [.keyNotAdded(lineMayRemain: false)])
    link.disconnect()
  }

  @Test func aTakeBackKeptOutIsMadeAgainAndToldOnlyIfItNeverGetsIn() async throws {
    network.put(server, at: "studio.lan")
    server.answers = [.locked, .done]
    #expect(try await takeBack(studio) == DeviceKeyRemoval.Outcome(line: .removed))
    #expect(server.removals == 2)
    #expect(server.lines == own)

    let held = Server(lines: own + [studioLine])
    held.answers = [.locked]
    network.put(held, at: "studio.lan")
    try keys.save(studioKey, for: studio.id)
    let outcome = try await takeBack(studio)
    #expect(outcome.lock == KeyFileLock(folder: folder))
    guard case .leftOnHost = outcome.line else { Issue.record("\(outcome)"); return }
    #expect(held.removals == AuthorizedKeys.lockAttempts)
    #expect(held.lines == own + [studioLine])
  }

  @Test func aChangeThatFailsIsNotMadeAgain() async {
    struct Lost: Error {}
    var attempts = 0
    await #expect(throws: Lost.self) {
      _ = try await AuthorizedKeys.whileLocked(pause: .zero) {
        attempts += 1
        if attempts == 1 { return .locked }
        throw Lost()
      }
    }
    #expect(attempts == 2)
  }
}

/// The commands the acceptance host runs, and `scripts/authorized-keys.test.mjs` runs several at once, are the app's.
@Suite struct AuthorizedKeysLockTests {
  private func script(_ name: String) throws -> String {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("scripts/acceptance/ssh-host/src/\(name)")
    return try String(contentsOf: file, encoding: .utf8)
      .replacingOccurrences(of: "{body}", with: "AAAA")
      .replacingOccurrences(of: "{line}", with: "ssh-ed25519 AAAA phone")
  }

  @Test func thePosixCommandsAreTheOnesTested() throws {
    #expect(
      AuthorizedKeys.command(.posix, .add(line: "ssh-ed25519 AAAA phone", body: "AAAA"))
        == "sh -c \(RemoteShell.posixWord(try script("add-key.sh")))")
    #expect(
      AuthorizedKeys.command(.posix, .remove(body: "AAAA"))
        == "sh -c \(RemoteShell.posixWord(try script("remove-key.sh")))")
  }

  @Test func theWindowsCommandsTakeTheirLockToo() throws {
    for change in [AuthorizedKeys.Change.add(line: "x AAAA", body: "AAAA"), .remove(body: "AAAA")] {
      let encoded = try #require(AuthorizedKeys.command(.powerShell, change).split(separator: " ").last)
      let data = try #require(Data(base64Encoded: String(encoded)))
      let script = try #require(String(data: data, encoding: .utf16LittleEndian))
      let lock = try #require(script.range(of: AuthorizedKeys.windowsLock))
      let first = try #require(script.range(of: "ReadAllBytes($file)"))
      #expect(lock.upperBound < first.lowerBound)
    }
  }
}
