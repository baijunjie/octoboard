import Foundation
import Observation
import OctoboardClient
import OctoboardSSH
import OctoboardTransport
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// A question a link asks while connecting, waiting for the user's answer. The continuation is resumed exactly once:
/// with the answer, or with nil/false when the user cancels or the device goes away.
struct PendingPrompt: Identifiable {
  enum Kind {
    case password(CheckedContinuation<String?, Never>)
    case privateKeyText(CheckedContinuation<PrivateKeyText?, Never>)
    case hostKey(fingerprint: String, CheckedContinuation<Bool, Never>)
    case startDaemon(CheckedContinuation<Bool, Never>)
    /// Whether to add the app's key: one line marked `mark` in `file` on the host.
    case deviceKey(file: String, mark: String, CheckedContinuation<DeviceKeyAnswer?, Never>)
  }

  let id = UUID()
  let device: Device
  let kind: Kind
  /// The name of the device whose key this connection signed in with, for the question of a key of its own.
  var lender: String?
}

/// A device that got no key of its own, for the user to be told of: after a sign-in with another's, although the user
/// agreed to one or could not be asked, or after any other because the host's file was locked.
struct KeyNotAddedNotice: Identifiable {
  let id = UUID()
  let device: Device
  /// Whether the device signed in with another's key.
  let borrowed: Bool
  /// Whether its line may be on the host all the same.
  var lineMayRemain = false
  /// The lock another change held on the host's file.
  var lock: KeyFileLock?
}

/// What taking a device's key back left behind, for the user to be told of: a line that may still be on the host, a
/// file the host may have left incomplete, or a private key the keychain kept.
struct KeyRemovalNotice: Identifiable {
  let id = UUID()
  /// The device as it was when its key was taken back.
  let device: Device
  let outcome: DeviceKeyRemoval.Outcome

  /// Whether there is anything to tell.
  var isWorthTelling: Bool { !outcome.leavesNothing }
}

/// A change that gives a device's key up, for the user to confirm: what they agreed to is this change of the device as
/// it was saved then, and nothing else.
struct KeyGiveUp: Equatable, Identifiable {
  let change: Device
  let saved: Device

  var id: Device.ID { saved.id }
}

/// A failure to read or write the saved devices.
struct StorageProblem: Identifiable {
  enum Kind { case list, save, remove }

  let id = UUID()
  let kind: Kind
  let detail: String
}

extension DeviceRepository {
  /// The app's own file and the Keychain.
  static var standard: DeviceRepository {
    DeviceRepository(file: DeviceRepository.defaultFile, keys: KeychainDeviceKeys())
  }
}

/// The devices the user saved, and the link to each one's daemon. Connecting hands the link to `ConnectedDevices`,
/// which keeps the device's client state; disconnecting takes it back. The model is the links' `LinkPrompter`: each
/// question reaches the interface as a pending prompt that the views present and answer.
@MainActor
@Observable
public final class SavedDevices {
  public private(set) var devices: [Device] = []
  private(set) var prompts: [PendingPrompt] = []
  var problem: StorageProblem?
  var cleanupWarning: UUID?
  /// What taking keys back left behind, told one at a time.
  var keyNotices: [KeyRemovalNotice] = []
  /// The keys that were not added after a sign-in with another device's, told one at a time.
  var keyNotAddedNotices: [KeyNotAddedNotice] = []
  /// The keys lent to devices for their next connection, by the borrower. In memory only: a loan the app is closed on
  /// is over, and the device signs in as it is saved to.
  private(set) var borrowings: [Device.ID: BorrowedKey] = [:]
  /// The devices whose key is being turned off.
  private(set) var turningKeyOff: Set<Device.ID> = []

  var presentingPromptSheet = false
  @ObservationIgnored var onCancelOpen: ((String) -> Void)?
  @ObservationIgnored var onDisconnect: ((String) -> Void)?
  @ObservationIgnored var onRemove: ((String) -> Void)?
  /// Called with a device whose account or machine was changed.
  @ObservationIgnored var onMove: ((String) -> Void)?

  @ObservationIgnored private let connected: ConnectedDevices
  @ObservationIgnored private let repository: DeviceRepository
  /// Whether `devices` holds what the file does. Until the file was read, an empty `devices` does not mean there are
  /// none, and nothing is saved over it.
  private(set) var isLoaded = false
  @ObservationIgnored private let connector: any RemoteHostConnector
  @ObservationIgnored private let keyMaker: any DeviceKeyMaker
  @ObservationIgnored private let keyAdditions = DeviceKeyAdditions()
  @ObservationIgnored private let endedLoans = EndedLoans()
  @ObservationIgnored private var linkRevision: UInt64 = 0
  @ObservationIgnored private var links: [Device.ID: ManagedDaemonLink] = [:]
  /// The application's name, which names the desktop application's bundle among the places `octoboardd` is looked for.
  @ObservationIgnored var directClient: (any DirectClient)? = DirectBridge.available
  @ObservationIgnored let directStore: any DirectKeyStore
  @ObservationIgnored private let pruneDirect: Bool
  @ObservationIgnored private let appName: String

  #if DEBUG && targetEnvironment(simulator)
    @ObservationIgnored var demoLaptop: ScriptedLink?
  #endif

  public init(
    connected: ConnectedDevices, repository: DeviceRepository? = nil,
    connector: any RemoteHostConnector = CitadelConnector(), keyMaker: any DeviceKeyMaker = Ed25519KeyMaker(),
    appName: String, directStore: (any DirectKeyStore)? = nil
  ) {
    self.connected = connected
    var store = repository ?? .standard
    var transport = connector
    #if DEBUG && targetEnvironment(simulator)
      if repository == nil, DemoDevices.isolatedLaptop {
        store.file = store.file.deletingLastPathComponent().appendingPathComponent("demo-devices.json")
        store.keys = KeychainDeviceKeys(service: "dev.octoboard.ios.demo-device-key")
        transport = DemoDevices.OfflineConnector()
      }
    #endif
    self.directStore = directStore ?? DirectKeychain.shared
    pruneDirect = directStore != nil || (repository == nil && store.file == DeviceRepository.defaultFile)
    self.repository = store
    self.connector = transport
    self.keyMaker = keyMaker
    self.appName = appName
    loadIfNeeded()
  }

  /// The client of `device` while it is connected or connecting.
  func client(of device: Device) -> DeviceClient? {
    connected.devices.first { $0.id == device.id.rawValue }
  }

  /// The saved device a client belongs to.
  func device(clientID: String) -> Device? {
    devices.first { $0.id.rawValue == clientID }
  }

  /// A saved record owns its own push binding even without SSH. Aliases need matching verified accounts.
  func sameAccount(_ first: String, _ second: String) -> Bool {
    guard !first.isEmpty, let a = device(clientID: first) else { return false }
    if first == second { return true }
    guard let b = device(clientID: second), let left = a.fingerprint, let right = b.fingerprint else { return false }
    return a.user == b.user && Fingerprint.same(left, right)
  }

  /// Where the device is reached, as the failure messages name it.
  func address(clientID: String) -> String? {
    device(clientID: clientID).map { "\($0.host):\($0.port)" }
  }

  // MARK: - The list

  /// Reads the saved devices unless they were read already, and returns whether they are: a failure is told as one of
  /// `kind`, and the next call tries again. The app may start while the phone is locked and the file unreadable, so
  /// this is called again as it becomes active, and before a device is saved.
  @discardableResult
  func loadIfNeeded(for kind: StorageProblem.Kind = .list) -> Bool {
    guard !isLoaded else { return true }
    guard commit(kind, { try repository.load() }) else { return false }
    isLoaded = true
    problem = nil
    if pruneDirect {
      do { try directStore.prune(keeping: Set(devices.compactMap { $0.direct?.device })) } catch {
        cleanupWarning = UUID()
      }
    }
    return true
  }

  /// What the user has to confirm before `change` is saved: nil unless it gives up a key the device has
  /// (`Device.givesUpKey(of:)`). A key being turned off was confirmed already.
  func keyGiveUp(by change: Device) -> KeyGiveUp? {
    guard let old = devices.first(where: { $0.id == change.id }), change.givesUpKey(of: old),
      !turningKeyOff.contains(old.id), DeviceKeyRemoval.hasKey(old, keys: repository.keys)
    else { return nil }
    return KeyGiveUp(change: change, saved: old)
  }

  /// Saves a new device, or the changes to a saved one, and returns whether it did; the link of a saved device takes
  /// the change. A save that fails changes nothing, on the host, in the key store or in the list. What the device keeps
  /// about its key is not the form's to change: it is kept as saved, and so is signing in with the key.
  ///
  /// Another address disconnects the device (its prompts cancelled) and connects it again there where it was connected.
  /// Its key and its pinned host key are kept, and the old address is not contacted. A change that gives the key up is
  /// saved only with what the user `confirmed`, which has to be this change of the device as it is saved now; the key
  /// is then taken back from its host, and the device signs in as before the key from then on.
  ///
  /// A new device may be saved `borrowing` the key of another for its next connection. It is not saved where that key
  /// is not lent any more, or not for its account or host key.
  @discardableResult
  func save(_ device: Device, confirmed: KeyGiveUp? = nil, borrowing: BorrowedKey? = nil) -> Bool {
    guard loadIfNeeded(for: .save) else { return false }
    guard let old = devices.first(where: { $0.id == device.id }) else {
      if let borrowing {
        guard borrowing.misfit(for: device) == nil, lends(borrowing) else { return false }
      }
      guard commit(.save, { try repository.save(device, in: devices) }) else { return false }
      borrowings[device.id] = borrowing
      return true
    }
    let giveUp = keyGiveUp(by: device)
    guard giveUp == nil || giveUp == confirmed else { return false }
    var device = device
    if old.authentication == .deviceKey || device.authentication == .deviceKey {
      device.authentication = old.authentication
    }
    device.deviceKey = old.deviceKey
    let moved = old.identity != device.identity
    let replaceLink = moved || giveUp != nil || old.authentication != device.authentication
    let reconnect = moved ? client(of: old) != nil : client(of: old)?.isConnected == true
    let selected = connected.selectedID == old.id.rawValue
    var key: Data?
    if giveUp != nil {
      // A key that cannot be read could not be taken back either: the change waits until it can.
      do {
        key = try repository.keys.key(for: old.id)
      } catch {
        problem = StorageProblem(kind: .save, detail: error.localizedDescription)
        return false
      }
    }
    guard commit(.save, { try repository.save(device, in: devices) }) else { return false }
    if replaceLink {
      // Retire the link synchronously. A retry can arrive before an asynchronous update reaches the old link.
      if moved {
        onDisconnect?(old.id.rawValue)
        onMove?(old.id.rawValue)
      }
      stopClient(old)
    }
    guard let applied = devices.first(where: { $0.id == device.id }) else { return true }
    // A loan is for one account on one machine, and for a device that signs in no other way the user chose since; a
    // corrected address keeps it, the pinned host key telling whether it is that machine.
    if let lent = borrowings[device.id],
      lent.misfit(for: applied) != nil || applied.authentication != old.authentication
    {
      borrowings[device.id] = nil
    }
    if replaceLink {
      if giveUp != nil && (old.mayHaveKeyLine || key != nil) { takeBack(old, key: key) }
      if reconnect {
        connect(applied)
        if selected { connected.selectedID = applied.id.rawValue }
      }
      return true
    }
    client(of: applied)?.name = applied.displayName
    updateLink(applied, replacing: old)
    return true
  }

  /// Disconnects a device and deletes it, taking its key back from the host; one that could not be deleted, or whose
  /// key cannot be read now to take its line out, stays as it was.
  func remove(_ device: Device) {
    guard let device = devices.first(where: { $0.id == device.id }) else { return }
    // A key being turned off is taken back already.
    let hasKey = !turningKeyOff.contains(device.id) && DeviceKeyRemoval.hasKey(device, keys: repository.keys)
    var key: Data?
    guard !hasKey || readKeyToTakeBack(of: device, for: .remove, into: &key) else { return }
    guard commit(.remove, { try repository.remove(device.id, from: devices) }) else { return }
    if let grant = device.direct {
      do { try directStore.delete(for: grant) } catch {
        cleanupWarning = UUID()
      }
    }
    disconnect(device)
    onRemove?(device.id.rawValue)
    if hasKey && (device.mayHaveKeyLine || key != nil) { takeBack(device, key: key) }
  }

  /// Turns the device's key on (the next connection asks before adding it) or off: one that is added is taken back
  /// from the host and from this app, as the user confirmed; either way the device is not asked about it again
  /// until it is turned on. A key that cannot be read now stays on, and that is told.
  func setDeviceKey(_ device: Device, enabled: Bool) {
    guard !turningKeyOff.contains(device.id),
      var current = devices.first(where: { $0.id == device.id }), current.identity == device.identity
    else { return }
    if enabled || !current.mayHaveKeyLine {
      if enabled {
        current.deviceKey.declined = false
        store(current)
      } else {
        store(current.keyTurnedOff())
      }
      return
    }
    var key: Data?
    guard readKeyToTakeBack(of: current, for: .save, into: &key) else { return }
    // The key is taken back only once the device is saved without it.
    guard store(current.keyTurnedOff()) else { return }
    turningKeyOff.insert(current.id)
    let removal = removal(of: current, key: key)
    Task {
      let outcome = await removal()
      turningKeyOff.remove(current.id)
      if outcome.leavesNothing { forgetKeyLine(of: current) }
      tell(KeyRemovalNotice(device: current, outcome: outcome))
    }
  }

  /// Forgets where the line of a key may be that `device` did not sign in with, once it is known to be gone.
  private func forgetKeyLine(of device: Device) {
    guard var current = devices.first(where: { $0.id == device.id }), current.authentication != .deviceKey,
      current.deviceKey.mark != nil, current.deviceKey == device.keyTurnedOff().deviceKey
    else { return }
    current.deviceKey.file = nil
    current.deviceKey.mark = nil
    store(current)
  }

  // MARK: - Borrowed keys

  /// The devices whose key a new device can borrow: those that sign in with one held here, known to have
  /// been accepted for the account and the host key pinned.
  func lenders() -> [Device] {
    let held = Set((try? repository.keys.storedDevices()) ?? [])
    return devices.filter { $0.lendableKey != nil && held.contains($0.id) }
  }

  /// Whether the key can still be borrowed: its device lends it as it is saved now, and the key can be read.
  func lends(_ borrowed: BorrowedKey) -> Bool {
    borrowed.isLent(by: devices.first { $0.id == borrowed.lender }) && readKey(borrowed.lender) != nil
  }

  private func borrowingEnded(_ device: Device, _ end: BorrowingEnd) {
    guard borrowings.removeValue(forKey: device.id) != nil else { return }
    if case .keyNotAdded(let lineMayRemain, let lock) = end {
      keyNotAddedNotices.append(
        KeyNotAddedNotice(device: device, borrowed: true, lineMayRemain: lineMayRemain, lock: lock))
    }
  }

  /// Whether another saved device signs in with a key of its own to the account the key of `device` was added for: it
  /// keeps that key when this one's is removed.
  func sharesAccount(_ device: Device) -> Bool {
    let account = device.keyTarget
    guard let fingerprint = account.fingerprint else { return false }
    return devices.contains { other in
      other.id != device.id && other.authentication == .deviceKey && other.keyTarget.user == account.user
        && other.keyTarget.fingerprint.map { Fingerprint.same($0, fingerprint) } == true
    }
  }

  /// Saves `device` over the saved one of its id and hands it to its link; false when it could not be saved.
  @discardableResult
  private func store(_ device: Device) -> Bool {
    guard let previous = devices.first(where: { $0.id == device.id }),
      commit(.save, { try repository.save(device, in: devices) })
    else { return false }
    updateLink(device, replacing: previous)
    return true
  }

  private func updateLink(_ device: Device, replacing previous: Device) {
    guard let link = links[device.id] else { return }
    linkRevision += 1
    let revision = linkRevision
    Task { await link.update(device, replacing: previous, revision: revision) }
  }

  private func readKey(_ id: Device.ID) -> Data? {
    (try? repository.keys.key(for: id)) ?? nil
  }

  /// Reads the private key of `device` for taking its line out. False where a line may be on the host and the key
  /// store fails, told as a failure of `kind`: the change waits, as deleting the key would leave no way to take the
  /// line out. A store that holds no key does not hold it up.
  private func readKeyToTakeBack(of device: Device, for kind: StorageProblem.Kind, into key: inout Data?) -> Bool {
    do {
      key = try repository.keys.key(for: device.id)
      return true
    } catch {
      guard device.mayHaveKeyLine else { return true }
      problem = StorageProblem(kind: kind, detail: error.localizedDescription)
      return false
    }
  }

  /// Takes the key of `device`, as it was, back from its host in the background, and tells what that left behind.
  private func takeBack(_ device: Device, key: Data?) {
    let removal = removal(of: device, key: key)
    Task { tell(KeyRemovalNotice(device: device, outcome: await removal())) }
  }

  /// The take-back of `device`'s key, ready to run off the main actor.
  private func removal(of device: Device, key: Data?) -> @Sendable () async -> DeviceKeyRemoval.Outcome {
    let takeBack = takeBack
    return { await takeBack(device, key) }
  }

  /// Takes a device's key back with the key given, off the main actor, once an addition still running for the device
  /// has ended: every take-back goes through it.
  private var takeBack: @Sendable (Device, Data?) async -> DeviceKeyRemoval.Outcome {
    let (keys, keyMaker, connector, name) = (repository.keys, keyMaker, connector, deviceName)
    return { [keyAdditions] device, key in
      await keyAdditions.run(for: device.id) {
        await DeviceKeyRemoval.takeBack(
          device, key: key, keys: keys, keyMaker: keyMaker, connector: connector, deviceName: name)
      }
    }
  }

  private func tell(_ notice: KeyRemovalNotice) {
    if notice.isWorthTelling { keyNotices.append(notice) }
  }

  // MARK: - Connecting

  /// Starts connecting to a device, or connects again after it stopped.
  @discardableResult
  func connect(_ device: Device) -> DeviceClient {
    let device = devices.first { $0.id == device.id } ?? device
    if let existing = client(of: device) {
      if case .disconnected = existing.state { existing.retry(manual: false) }
      return existing
    }
    #if DEBUG && targetEnvironment(simulator)
      if let demoLaptop, device.id == demoLaptop.deviceID {
        return connected.add(id: device.id.rawValue, name: device.displayName, link: demoLaptop)
      }
    #endif
    return connected.add(id: device.id.rawValue, name: device.displayName, link: link(for: device))
  }

  /// Retire the link before a new attempt can race its asynchronous disconnect. A key the device borrowed is not used
  /// past it.
  func disconnect(_ device: Device) {
    borrowings[device.id] = nil
    onDisconnect?(device.id.rawValue)
    stopClient(device)
  }

  private func stopClient(_ device: Device) {
    onCancelOpen?(device.id.rawValue)
    links[device.id] = nil
    connected.remove(id: device.id.rawValue)
    cancelPrompts(for: device.id)
  }

  @ObservationIgnored private var suspensionRevision: UInt64 = 0

  func directNetworkChanged() {
    for link in links.values where link.usesDirect { Task { await link.networkChanged() } }
  }

  func suspendDirect(_ value: Bool) {
    suspensionRevision += 1
    let revision = suspensionRevision
    for link in links.values where link.usesDirect {
      Task { await link.suspendDirect(value, revision: revision) }
    }
  }

  func finishPairing(
    _ grant: DirectGrant, target: DirectTarget, existing: Device?,
    session: any DirectSession, deadline: ContinuousClock.Instant
  ) async throws -> Device {
    do {
      try Task.checkCancellation()
      guard ContinuousClock.now < deadline else { throw DirectFailure.expired }
      return try installDirect(grant, target: target, existing: existing, session: session)
    } catch {
      do { try directStore.delete(for: grant) } catch {
        cleanupWarning = UUID()
      }
      await session.close()
      throw error
    }
  }

  func pairingRecord(_ selected: Device) -> Device? {
    devices.first { $0.id == selected.id && $0.identity == selected.identity && $0.direct == selected.direct }
  }

  func installDirect(
    _ grant: DirectGrant, target: DirectTarget, existing: Device?,
    session: any DirectSession
  ) throws -> Device {
    guard loadIfNeeded(for: .save) else { throw DirectFailure.keyUnavailable }
    guard grant.valid, grant.computer == target.computer, grant.origin == target.origin else {
      throw DirectFailure.mismatch
    }
    let current = existing.flatMap(pairingRecord)
    if existing != nil && current == nil { throw DirectFailure.deviceChanged }
    if devices.contains(where: { $0.direct?.computer == grant.computer && $0.id != current?.id }) {
      throw DirectFailure.duplicate
    }
    if let pin = current?.direct {
      guard pin.computer == grant.computer, pin.device != grant.device else { throw DirectFailure.mismatch }
    }
    var device =
      current ?? target.ssh.flatMap(ConnectionDetails.init)?.device()
      ?? Device(name: target.name, user: "", host: "")
    if existing == nil {
      device.name = target.name
      // An invitation is not a previously verified SSH host.
      device.fingerprint = nil
    }
    device.direct = grant
    guard commit(.save, { try repository.save(device, in: devices) }) else { throw DirectFailure.keyUnavailable }
    if let existing = current {
      disconnect(existing)
      if let pin = existing.direct {
        do { try directStore.delete(for: pin) } catch {
          cleanupWarning = UUID()
        }
      }
    }
    connected.add(id: device.id.rawValue, name: device.displayName, link: link(for: device, approved: session))
    return device
  }

  func switchToSSH(_ device: Device) -> DeviceClient? {
    guard devices.contains(device), device.hasSSH, device.direct != nil,
      let current = client(of: device), current.directFailure?.offersSSH == true
    else { return nil }
    disconnect(device)
    return connected.add(id: device.id.rawValue, name: device.displayName, link: link(for: device, overSSH: true))
  }

  private func link(for device: Device, overSSH: Bool = false, approved: (any DirectSession)? = nil)
    -> ManagedDaemonLink
  {
    if let link = links[device.id] { return link }
    let events = LinkEvents(saved: self)
    var environment = ManagedDaemonLink.Environment(
      connector: connector, keys: repository.keys, keyMaker: keyMaker, prompter: events, deviceName: deviceName,
      appName: appName,
      deviceChanged: { previous, changed in
        Task { @MainActor in events.current(for: previous)?.linkChanged(from: previous, to: changed) }
      })
    environment.directClient = directClient
    environment.keyAdditions = keyAdditions
    environment.endedLoans = endedLoans
    environment.savedDevice = { id in
      await MainActor.run { events.saved?.devices.first { $0.id == id } }
    }
    environment.borrowingEnded = { device, end in
      // From a link retired meanwhile too: the loan is over for the one that replaced it.
      Task { @MainActor in events.saved?.borrowingEnded(device, end) }
    }
    environment.keyFileLocked = { device, lock in
      Task { @MainActor in
        events.current(for: device)?.keyNotAddedNotices.append(
          KeyNotAddedNotice(device: device, borrowed: false, lock: lock))
      }
    }
    let link = ManagedDaemonLink(
      device: device, borrowing: borrowings[device.id], environment: environment, userSelectedSSH: overSSH,
      approved: approved)
    events.link = link
    links[device.id] = link
    return link
  }

  /// Even switching back to the original method must not revive a retired link's questions or pending writes.
  @MainActor
  private final class LinkEvents: LinkPrompter {
    weak var saved: SavedDevices?
    weak var link: ManagedDaemonLink?

    init(saved: SavedDevices) { self.saved = saved }

    func current(for device: Device) -> SavedDevices? {
      guard let link, let saved, saved.links[device.id] === link else { return nil }
      return saved
    }

    func password(for device: Device) async -> String? {
      await current(for: device)?.password(for: device)
    }

    func privateKeyText(for device: Device) async -> PrivateKeyText? {
      await current(for: device)?.privateKeyText(for: device)
    }

    func confirmHostKey(fingerprint: String, for device: Device) async -> Bool {
      await current(for: device)?.confirmHostKey(fingerprint: fingerprint, for: device) ?? false
    }

    func offerToStartDaemon(on device: Device) async -> Bool {
      await current(for: device)?.offerToStartDaemon(on: device) ?? false
    }

    func offerDeviceKey(file: String, mark: String, for device: Device) async -> DeviceKeyAnswer? {
      await current(for: device)?.offerDeviceKey(file: file, mark: mark, for: device)
    }
  }

  /// The link changed the device: a host key pinned, the device key added or confirmed at a new address, or the user's
  /// no to adding it. Only what
  /// the link decides is taken, and only while the device still names the account the link reached: an edit made
  /// meanwhile is not undone by the link's older copy. The link already goes by the change, so the list keeps it even
  /// where saving it fails, and the next save writes it.
  private func linkChanged(from previous: Device, to device: Device) {
    guard let index = devices.firstIndex(where: { $0.id == device.id }), devices[index].identity == device.identity
    else { return }
    var saved = devices[index]
    if saved.fingerprint == previous.fingerprint {
      saved.fingerprint = device.fingerprint
    }
    if saved.authentication == previous.authentication, saved.deviceKey == previous.deviceKey {
      saved.authentication = device.authentication
      saved.deviceKey = device.deviceKey
    }
    guard saved != devices[index] else { return }
    devices[index] = saved
    commit(.save) {
      try repository.save(devices)
      return devices
    }
  }

  var deviceName: String {
    #if canImport(UIKit)
      UIDevice.current.name
    #else
      ProcessInfo.processInfo.hostName
    #endif
  }

  /// Takes the list `change` read or saved; a failure is told as one of `kind` and leaves the list as it was.
  @discardableResult
  private func commit(_ kind: StorageProblem.Kind, _ change: () throws -> [Device]) -> Bool {
    do {
      devices = try change()
      return true
    } catch {
      problem = StorageProblem(kind: kind, detail: error.localizedDescription)
      return false
    }
  }

  // MARK: - Prompts

  private func cancelSignIn(_ device: Device) {
    // There is no device view to preserve before the first snapshot. Leave the row ready for a fresh sign-in.
    if let client = client(of: device), !client.store.hasSnapshot {
      stopClient(device)
    } else {
      onCancelOpen?(device.id.rawValue)
    }
  }

  func answer(_ id: PendingPrompt.ID, password: String?) {
    guard let prompt = take(id), case .password(let continuation) = prompt.kind else { return }
    if password == nil { cancelSignIn(prompt.device) }
    continuation.resume(returning: password)
  }

  func answer(_ id: PendingPrompt.ID, privateKeyText: PrivateKeyText?) {
    guard let prompt = take(id), case .privateKeyText(let continuation) = prompt.kind else { return }
    if privateKeyText == nil { cancelSignIn(prompt.device) }
    continuation.resume(returning: privateKeyText)
  }

  func answer(_ id: PendingPrompt.ID, confirmed: Bool) {
    guard let prompt = take(id) else { return }
    switch prompt.kind {
    case .hostKey(_, let continuation), .startDaemon(let continuation):
      if !confirmed { onCancelOpen?(prompt.device.id.rawValue) }
      continuation.resume(returning: confirmed)
    case .deviceKey(_, _, let continuation): continuation.resume(returning: confirmed ? .add : .decline)
    case .password(let continuation): continuation.resume(returning: nil)
    case .privateKeyText(let continuation): continuation.resume(returning: nil)
    }
  }

  /// Ends a question with no answer: a password or the device key is then asked again later, and nothing is
  /// remembered; a confirmation counts as not given. Nothing for a question already answered.
  func cancel(_ id: PendingPrompt.ID) {
    guard let prompt = take(id) else { return }
    switch prompt.kind {
    case .hostKey(_, let continuation), .startDaemon(let continuation):
      onCancelOpen?(prompt.device.id.rawValue)
      continuation.resume(returning: false)
    case .deviceKey(_, _, let continuation): continuation.resume(returning: nil)
    case .password(let continuation):
      cancelSignIn(prompt.device)
      continuation.resume(returning: nil)
    case .privateKeyText(let continuation):
      cancelSignIn(prompt.device)
      continuation.resume(returning: nil)
    }
  }

  private func take(_ id: PendingPrompt.ID) -> PendingPrompt? {
    guard let index = prompts.firstIndex(where: { $0.id == id }) else { return nil }
    return prompts.remove(at: index)
  }

  private func cancelPrompts(for device: Device.ID) {
    for prompt in prompts where prompt.device.id == device {
      cancel(prompt.id)
    }
  }
}

extension SavedDevices: LinkPrompter {
  public func password(for device: Device) async -> String? {
    await withCheckedContinuation { prompts.append(PendingPrompt(device: device, kind: .password($0))) }
  }

  public func privateKeyText(for device: Device) async -> PrivateKeyText? {
    await withCheckedContinuation { prompts.append(PendingPrompt(device: device, kind: .privateKeyText($0))) }
  }

  public func confirmHostKey(fingerprint: String, for device: Device) async -> Bool {
    await withCheckedContinuation {
      prompts.append(PendingPrompt(device: device, kind: .hostKey(fingerprint: fingerprint, $0)))
    }
  }

  public func offerToStartDaemon(on device: Device) async -> Bool {
    await withCheckedContinuation { prompts.append(PendingPrompt(device: device, kind: .startDaemon($0))) }
  }

  public func offerDeviceKey(file: String, mark: String, for device: Device) async -> DeviceKeyAnswer? {
    await withCheckedContinuation {
      prompts.append(
        PendingPrompt(
          device: device, kind: .deviceKey(file: file, mark: mark, $0), lender: borrowings[device.id]?.name))
    }
  }
}

#if DEBUG
  extension SavedDevices {
    /// Deletes every private key the keychain holds, of saved devices or not, which outlives the app on a simulator;
    /// for `-resetState` (`LaunchDevices`), so each UI test starts with none.
    func forgetEveryKey() {
      for id in (try? repository.keys.storedDevices()) ?? [] { try? repository.keys.delete(for: id) }
    }

  }
#endif

extension EnvironmentValues {
  /// The saved devices, for the views that name a device's address; nil where there are none.
  @Entry var savedDevices: SavedDevices?
}
