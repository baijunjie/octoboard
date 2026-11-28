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
    case hostKey(fingerprint: String, CheckedContinuation<Bool, Never>)
    case startDaemon(CheckedContinuation<Bool, Never>)
    /// Whether to add the app's key: one line marked `mark` in `file` on the host.
    case deviceKey(file: String, mark: String, CheckedContinuation<DeviceKeyAnswer?, Never>)
  }

  let id = UUID()
  let device: Device
  let kind: Kind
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
    // Application Support always exists for an app; the fallback only keeps the screen usable if it somehow does not.
    let file =
      (try? DeviceRepository.defaultFile())
      ?? FileManager.default.temporaryDirectory.appendingPathComponent("devices.json")
    return DeviceRepository(file: file, keys: KeychainDeviceKeys())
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
  /// Why the saved devices could not be read when the app started; kept after the alert telling it is dismissed, so
  /// that the clean-up never takes an unread list for an empty one.
  private(set) var listUnread: String?
  /// What taking keys back left behind, told one at a time.
  var keyNotices: [KeyRemovalNotice] = []
  /// The devices whose key is being turned off.
  private(set) var turningKeyOff: Set<Device.ID> = []

  @ObservationIgnored private let connected: ConnectedDevices
  @ObservationIgnored private let repository: DeviceRepository
  @ObservationIgnored private let connector: any RemoteHostConnector
  @ObservationIgnored private let keyMaker: any DeviceKeyMaker
  @ObservationIgnored private var links: [Device.ID: ManagedDaemonLink] = [:]
  /// The application's name, which names the desktop application's bundle among the places `octoboardd` is looked for.
  @ObservationIgnored private let appName: String

  public init(
    connected: ConnectedDevices, repository: DeviceRepository? = nil,
    connector: any RemoteHostConnector = CitadelConnector(), keyMaker: any DeviceKeyMaker = Ed25519KeyMaker(),
    appName: String
  ) {
    self.connected = connected
    self.repository = repository ?? .standard
    self.connector = connector
    self.keyMaker = keyMaker
    self.appName = appName
    do {
      devices = try self.repository.load()
    } catch {
      problem = StorageProblem(kind: .list, detail: error.localizedDescription)
      listUnread = error.localizedDescription
    }
  }

  /// The client of `device` while it is connected or connecting.
  func client(of device: Device) -> DeviceClient? {
    connected.devices.first { $0.id == device.id.rawValue }
  }

  /// The saved device a client belongs to.
  func device(clientID: String) -> Device? {
    devices.first { $0.id.rawValue == clientID }
  }

  /// Where the device is reached, as the failure messages name it.
  func address(clientID: String) -> String? {
    device(clientID: clientID).map { "\($0.host):\($0.port)" }
  }

  // MARK: - The list

  /// Saves a new device, or the changes to a saved one; the link of a saved device takes the change. What the device
  /// keeps about its key is not the form's to change: it is kept as saved. A change of account or machine disconnects
  /// the device first (its prompts cancelled), takes its key back from the old host, and connects it again at the new
  /// address where it was connected.
  func save(_ device: Device) {
    guard let old = devices.first(where: { $0.id == device.id }) else {
      devices.append(device)
      persist(.save)
      return
    }
    var device = device
    device.authentication = old.authentication
    device.deviceKey = old.deviceKey
    let moved = old.identity != device.identity
    let wasConnected = client(of: old) != nil
    let key = moved && DeviceKeyRemoval.hasKey(old, keys: repository.keys) ? readKey(old.id) : nil
    if moved {
      disconnect(old)
      links[device.id] = nil
    }
    devices = repository.applying(device, to: devices)
    persist(.save)
    guard let applied = devices.first(where: { $0.id == device.id }) else { return }
    if moved {
      if old.authentication == .deviceKey || key != nil { takeBack(old, key: key) }
      if wasConnected { connect(applied, show: false) }
      return
    }
    client(of: applied)?.name = applied.displayName
    if let link = links[device.id] {
      Task { await link.update(applied) }
    }
  }

  /// Disconnects a device and deletes it, taking its key back from the host.
  func remove(_ device: Device) {
    let key = DeviceKeyRemoval.hasKey(device, keys: repository.keys) ? readKey(device.id) : nil
    disconnect(device)
    links[device.id] = nil
    devices = repository.removing(device.id, from: devices)
    persist(.remove)
    if device.authentication == .deviceKey || key != nil { takeBack(device, key: key) }
  }

  /// Turns the device's key on (the next connection asks before adding it) or off: one that is added is taken back
  /// from the host and from this app first, as the user confirmed; either way the device is not asked about it again
  /// until it is turned on.
  func setDeviceKey(_ device: Device, enabled: Bool) {
    guard var current = devices.first(where: { $0.id == device.id }) else { return }
    if enabled || current.authentication != .deviceKey {
      current.deviceKey.declined = !enabled
      store(current)
      return
    }
    guard !turningKeyOff.contains(current.id) else { return }
    turningKeyOff.insert(current.id)
    let key = readKey(current.id)
    let removal = removal(of: current, key: key)
    Task {
      let outcome = await removal()
      turningKeyOff.remove(current.id)
      if let latest = devices.first(where: { $0.id == current.id }), latest.identity == current.identity {
        store(latest.keyTurnedOff())
      }
      tell(KeyRemovalNotice(device: current, outcome: outcome))
    }
  }

  /// Saves `device` over the saved one of its id and hands it to its link.
  private func store(_ device: Device) {
    guard let index = devices.firstIndex(where: { $0.id == device.id }) else { return }
    devices[index] = device
    persist(.save)
    if let link = links[device.id] {
      Task { await link.update(device) }
    }
  }

  private func readKey(_ id: Device.ID) -> Data? {
    (try? repository.keys.key(for: id)) ?? nil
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

  /// Takes a device's key back with the key given, off the main actor: every take-back goes through it.
  private var takeBack: @Sendable (Device, Data?) async -> DeviceKeyRemoval.Outcome {
    let (keys, keyMaker, connector, name) = (repository.keys, keyMaker, connector, deviceName)
    return { device, key in
      await DeviceKeyRemoval.takeBack(
        device, key: key, keys: keys, keyMaker: keyMaker, connector: connector, deviceName: name)
    }
  }

  private func tell(_ notice: KeyRemovalNotice) {
    if notice.isWorthTelling { keyNotices.append(notice) }
  }

  // MARK: - The clean-up before uninstalling

  /// What of this app's keys is in effect: the keys added on the saved devices' hosts, and the private keys the
  /// keychain holds. A device whose key is being turned off is left out; saved devices that could not be read make
  /// the listing incomplete rather than empty.
  func keysInEffect() -> DeviceKeyCleanup.Listing {
    DeviceKeyCleanup.list(
      devices, keys: repository.keys, busy: turningKeyOff,
      devicesUnread: listUnread)
  }

  /// Takes back every key `listing` names side by side and turns each installed key off as its host answers, the
  /// device itself staying ("Clean up before uninstalling" in `docs/product/remote-devices-in-the-ios-app.md`);
  /// returns what became of each. What is left behind is reported in the results, not as notices. The devices are held as turning their
  /// key off meanwhile, so neither a single switch-off nor another listing acts on them. A key a connection is adding
  /// at the same moment is stored before its line is written, so the clean-up may list it (as a private key alone) and
  /// remove it; the connection then finds its key gone, takes its line out again and does not record it as added.
  /// One stored after the listing is not seen here and stays, as a key added after the clean-up.
  func removeAllKeys(_ listing: DeviceKeyCleanup.Listing) async -> [DeviceKeyCleanup.Result] {
    let targets = DeviceKeyCleanup.targets(listing).filter { !turningKeyOff.contains($0.id) }
    let held = Set(targets.map(\.id))
    turningKeyOff.formUnion(held)
    defer { turningKeyOff.subtract(held) }
    return await DeviceKeyCleanup.removeAll(targets, keys: repository.keys, takeBack: takeBack) { [weak self] result in
      await self?.keyTakenBack(result)
    }
  }

  /// Turns off the key of the device `result` is about, as soon as its host answered.
  private func keyTakenBack(_ result: DeviceKeyCleanup.Result) {
    let latest = devices.first { $0.id == result.item.id }
    if let device = DeviceKeyCleanup.turnedOff(after: result, latest: latest) { store(device) }
  }

  // MARK: - Connecting

  /// Starts connecting to a device, or connects again after it stopped; `show` opens its screen.
  func connect(_ device: Device, show: Bool) {
    let id = device.id.rawValue
    if let existing = client(of: device) {
      if case .disconnected = existing.state { existing.retry() }
    } else {
      connected.add(id: id, name: device.displayName, link: link(for: device))
    }
    if show { connected.selectedID = id }
  }

  /// Disconnects a device; the link stays, ready to connect again.
  func disconnect(_ device: Device) {
    cancelPrompts(for: device.id)
    connected.remove(id: device.id.rawValue)
  }

  private func link(for device: Device) -> ManagedDaemonLink {
    if let link = links[device.id] { return link }
    let link = ManagedDaemonLink(
      device: device,
      environment: ManagedDaemonLink.Environment(
        connector: connector, keys: repository.keys, keyMaker: keyMaker, prompter: self, deviceName: deviceName,
        appName: appName,
        deviceChanged: { [weak self] changed in
          Task { @MainActor in self?.linkChanged(changed) }
        }))
    links[device.id] = link
    return link
  }

  /// The link changed the device: a host key pinned, the device key added, or the user's no to adding it. Only what
  /// the link decides is taken, and only while the device still names the account the link reached: an edit made
  /// meanwhile is not undone by the link's older copy.
  private func linkChanged(_ device: Device) {
    guard let index = devices.firstIndex(where: { $0.id == device.id }), devices[index].identity == device.identity
    else { return }
    devices[index].fingerprint = device.fingerprint
    devices[index].authentication = device.authentication
    devices[index].deviceKey = device.deviceKey
    persist(.save)
  }

  private var deviceName: String {
    #if canImport(UIKit)
      UIDevice.current.name
    #else
      ProcessInfo.processInfo.hostName
    #endif
  }

  private func persist(_ kind: StorageProblem.Kind) {
    do {
      try repository.save(devices)
    } catch {
      problem = StorageProblem(kind: kind, detail: error.localizedDescription)
    }
  }

  // MARK: - Prompts

  func answer(_ id: PendingPrompt.ID, password: String?) {
    guard let prompt = take(id), case .password(let continuation) = prompt.kind else { return }
    continuation.resume(returning: password)
  }

  func answer(_ id: PendingPrompt.ID, confirmed: Bool) {
    guard let prompt = take(id) else { return }
    switch prompt.kind {
    case .hostKey(_, let continuation), .startDaemon(let continuation): continuation.resume(returning: confirmed)
    case .deviceKey(_, _, let continuation): continuation.resume(returning: confirmed ? .add : .decline)
    case .password(let continuation): continuation.resume(returning: nil)
    }
  }

  /// Ends a question with no answer: a password or the device key is then asked again later, and nothing is
  /// remembered; a confirmation counts as not given.
  private func cancel(_ id: PendingPrompt.ID) {
    guard let prompt = take(id) else { return }
    switch prompt.kind {
    case .hostKey(_, let continuation), .startDaemon(let continuation): continuation.resume(returning: false)
    case .deviceKey(_, _, let continuation): continuation.resume(returning: nil)
    case .password(let continuation): continuation.resume(returning: nil)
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
      prompts.append(PendingPrompt(device: device, kind: .deviceKey(file: file, mark: mark, $0)))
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

    /// Stores a private key for a device that is not saved, which the clean-up before uninstalling lists and removes
    /// from the keychain alone; for `-strayDeviceKey` (`LaunchDevices`).
    func storeStrayKey() {
      try? repository.keys.save(keyMaker.makeKey(), for: .make())
    }
  }
#endif

extension EnvironmentValues {
  /// The saved devices, for the views that name a device's address; nil where there are none.
  @Entry var savedDevices: SavedDevices?
}
