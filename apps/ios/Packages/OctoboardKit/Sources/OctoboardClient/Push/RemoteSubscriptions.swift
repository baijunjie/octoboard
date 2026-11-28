import Foundation
import Observation

/// One device's binding as the phone keeps it: opaque names and dates, never the push token.
struct RemoteSubscription: Codable, Equatable {
  enum Phase: String, Codable {
    /// Consented to, enrolled and known to the daemon.
    case active
    /// Turned off here, or never fully turned on, and not confirmed as revoked by the push service yet.
    case revoking
    /// Over for the push service, which confirmed it or is no longer to be asked; only the daemon is still to be told.
    case revoked
  }

  var device: String
  var service: RemoteCapability
  var binding: String
  var generation: Int
  var expiresAt: Date
  var phase = Phase.active
  /// Whether the daemon was told of this generation and expiry, or, once turned off, to stop sending.
  var reported = false
}

/// Where a device's remote notifications stand, as its settings show them.
public enum RemoteSubscriptionStatus: Equatable, Sendable {
  case off
  case turningOn
  case on
  /// On, but alerts may be late or missing for now.
  case degraded
  /// Turned off here and not confirmed by the push service.
  case turningOff
}

/// The devices that may send this installation remote alerts. Only the user's consent on this phone adds one
/// (`turnOn`), and only turning it off, losing the permission to notify, a change of the device's address or expiry
/// ends it: closing the connection does not. So does a daemon that moves to another push service, or an app that no
/// longer approves the one a binding was made at, which is then sent nothing more. Turning off counts as done once the push service confirms it, so what it
/// has not confirmed is kept and asked again.
///
/// One task at a time brings the bindings up to date (`sync`), so answers of two rounds never cross.
@MainActor
@Observable
public final class RemoteSubscriptions {
  private(set) var records: [RemoteSubscription]
  /// The devices being turned on, each with the attempt that does it: turning off and on again starts another.
  private var turningOn: [String: UUID] = [:]
  /// The bindings whose last refresh or report failed, or whose daemon says it cannot send properly.
  private var troubled: Set<String> = []

  @ObservationIgnored private let services: RemoteNotificationServices?
  @ObservationIgnored private let storage: any ClientSettingsStorage
  @ObservationIgnored private let client: @MainActor (String) -> DeviceClient?
  @ObservationIgnored private let now: @MainActor () -> Date
  @ObservationIgnored private var token: PushToken?
  /// When each binding was last refreshed with this launch's token.
  @ObservationIgnored private var refreshed: [String: Date] = [:]
  @ObservationIgnored private var syncing: Task<Void, Never>?
  @ObservationIgnored private var syncAgain = false

  private static let storageKey = "remoteNotifications"

  /// `client` finds the connected client of a device.
  public init(
    services: RemoteNotificationServices?, storage: any ClientSettingsStorage,
    now: @escaping @MainActor () -> Date = { .now }, client: @escaping @MainActor (String) -> DeviceClient?
  ) {
    self.services = services?.approved.isEmpty == false ? services : nil
    self.storage = storage
    self.now = now
    self.client = client
    records =
      storage.data(forKey: Self.storageKey)
      .flatMap { try? JSONDecoder().decode([RemoteSubscription].self, from: $0) } ?? []
  }

  // MARK: - What the interface reads

  /// The push service `device` would send through; nil where it supports none this installation can use, and nothing is
  /// offered.
  public func offer(for device: String) -> RemoteCapability? {
    guard let services, let client = client(device), client.isConnected,
      let named = services.host.capability(of: client),
      named.topic == services.registrar.topic, named.environment == services.registrar.environment
    else { return nil }
    return services.approved.first { $0 == named }
  }

  public func status(of device: String) -> RemoteSubscriptionStatus {
    if turningOn[device] != nil { return .turningOn }
    if let active = active(device) { return troubled.contains(active.binding) ? .degraded : .on }
    return records.contains { $0.device == device && $0.phase == .revoking && isApproved($0) } ? .turningOff : .off
  }

  /// Whether `device`'s events reach this phone as remote alerts, and so as nothing else. It holds while sending is
  /// degraded too: a missed alert is preferred to one shown twice, or to one its daemon's settings left out.
  public func delivers(_ device: String) -> Bool { active(device) != nil }

  /// The device a binding belongs to while it is on; nil for one turned off or never made here.
  public func device(of binding: String) -> String? {
    records.first { $0.binding == binding && isActive($0) }?.device
  }

  // MARK: - Changes

  /// Enrolls `device`, once the user has consented to it. False when it did not come about, which leaves it off.
  ///
  /// The binding is on only once the daemon took its first report. Until then it is kept as one to revoke, so an
  /// answer that is lost, or an app that ends midway, leaves none behind that nobody sees.
  public func turnOn(_ device: String) async -> Bool {
    guard let services, let client = client(device), let capability = offer(for: device), active(device) == nil,
      turningOn[device] == nil
    else { return false }
    let attempt = UUID()
    turningOn[device] = attempt
    defer {
      if turningOn[device] == attempt { turningOn[device] = nil }
      sync()
    }
    guard let token = await currentToken(), let key = installationKey(),
      let installation = SignedRelay.publicKey(of: key), let relay = services.relay(capability.origin, key),
      turningOn[device] == attempt,
      let grant = try? await services.host.pair(client, installation: installation), grant.capability == capability,
      RemoteAlert.isOpaqueID(grant.binding), record(grant.binding) == nil, turningOn[device] == attempt
    else { return false }
    let binding = grant.binding
    records.append(
      RemoteSubscription(
        device: device, service: capability, binding: binding, generation: 0,
        expiresAt: now().addingTimeInterval(Self.longestTerm), phase: .revoking))
    save()
    guard let state = try? await relay.enroll(binding: binding, token: token) else { return false }
    change(binding) {
      $0.generation = state.generation
      $0.expiresAt = state.expiresAt
    }
    guard turningOn[device] == attempt,
      case .active(let ready)? = try? await services.host.report(client, binding: binding, state: state),
      turningOn[device] == attempt, record(binding) != nil
    else { return false }
    // Enrolling revoked this installation's earlier bindings of the same daemon.
    records.removeAll { $0.device == device && $0.service == capability && $0.binding != binding }
    change(binding) {
      $0.phase = .active
      $0.reported = true
    }
    if token == self.token { refreshed[binding] = now() }
    if !ready { troubled.insert(binding) }
    return true
  }

  /// Turns `device` off: its alerts are no longer shown here from now on, and the push service is asked to revoke.
  public func turnOff(_ device: String) {
    turningOn[device] = nil
    revoke { $0.device == device }
  }

  /// `device` was removed, or now names another account or machine: it is turned off, and there is no daemon left to
  /// tell.
  public func forget(_ device: String) {
    turnOff(device)
    for index in records.indices where records[index].device == device { records[index].reported = true }
    records.removeAll { $0.device == device && $0.phase == .revoked }
    save()
  }

  /// The app came to the front, with notifications allowed or not. Without permission nothing can be shown, so every
  /// subscription ends and takes a new consent once it is allowed again.
  public func becameActive(allowed: Bool) {
    if !allowed {
      turningOn.removeAll()
      revoke { _ in true }
    }
    sync()
  }

  /// A device connected: its daemon is asked about its binding again, since it may no longer hold it, and what waits
  /// for an answer is tried again.
  public func connected(_ device: String) {
    dropChangedServices()
    if let active = active(device) { change(active.binding) { $0.reported = false } }
    sync()
  }

  /// How long an enrollment without an answer is kept to be revoked: a binding ends by itself within its term.
  private static let longestTerm: TimeInterval = 30 * 24 * 60 * 60
  /// How long a refresh stands. An app that is opened daily and never restarted keeps its bindings from expiring.
  private static let refreshInterval: TimeInterval = 24 * 60 * 60
  /// How long after a refresh the daemon's demand for a newer one is met without waiting for the next occasion.
  private static let retryInterval: TimeInterval = 60

  private func revoke(where matches: (RemoteSubscription) -> Bool) {
    var changed = false
    for index in records.indices where records[index].phase == .active && matches(records[index]) {
      records[index].phase = .revoking
      records[index].reported = false
      troubled.remove(records[index].binding)
      changed = true
    }
    guard changed else { return }
    save()
    sync()
  }

  private func active(_ device: String) -> RemoteSubscription? {
    records.first { $0.device == device && isActive($0) }
  }

  private func isActive(_ record: RemoteSubscription) -> Bool {
    record.phase == .active && isApproved(record) && !hasLeft(record)
  }

  private func isApproved(_ record: RemoteSubscription) -> Bool {
    services?.approved.contains(record.service) == true
  }

  /// Whether the daemon said, in the last snapshot this launch has of it, that it no longer sends through the service
  /// the binding was made at. A device that is merely not connected says nothing. It is read from the snapshot and not
  /// from the connection, since the events a snapshot brings are announced before the client counts as connected.
  private func hasLeft(_ record: RemoteSubscription) -> Bool {
    guard let host = services?.host, let client = client(record.device), client.store.hasSnapshot else { return false }
    return host.capability(of: client) != record.service
  }

  private func dropChangedServices() { revoke { isApproved($0) && hasLeft($0) } }

  private func save() {
    storage.set(records.isEmpty ? nil : try? JSONEncoder().encode(records), forKey: Self.storageKey)
  }

  /// The installation's key, made when there is none; nil when it cannot be read or kept.
  private func installationKey() -> Data? {
    guard let keys = services?.keys else { return nil }
    do {
      if let key = try keys.load() { return key }
      let key = SignedRelay.makeKey()
      try keys.save(key)
      return key
    } catch { return nil }
  }

  private func currentToken() async -> PushToken? {
    if let token { return token }
    guard let registered = await services?.registrar.register() else { return nil }
    token = registered
    return registered
  }

  // MARK: - Bringing the bindings up to date

  private func sync() {
    guard services != nil, !records.isEmpty else { return }
    syncAgain = true
    guard syncing == nil else { return }
    syncing = Task { [weak self] in
      while let self, self.syncAgain {
        self.syncAgain = false
        await self.syncOnce()
      }
      self?.syncing = nil
    }
  }

  private func syncOnce() async {
    dropExpired()
    dropUnapproved()
    dropChangedServices()
    let key: Data
    do {
      guard let stored = try services?.keys.load() else {
        // Settings restored on another phone, whose Keychain holds no key: none of these is this installation's.
        records.removeAll()
        save()
        return
      }
      key = stored
    } catch { return }
    if records.contains(where: { $0.phase == .active }) { _ = await currentToken() }
    for binding in records.map(\.binding) where !isTurningOn(binding) {
      await syncRelay(binding, key: key)
      await syncHost(binding)
    }
  }

  private func dropExpired() {
    let date = now()
    guard records.contains(where: { $0.expiresAt <= date }) else { return }
    records.removeAll { $0.expiresAt <= date }
    save()
  }

  /// A service that is no longer approved is asked nothing, not even to revoke. The daemon still is, over its own
  /// connection, and has the service revoke the binding; otherwise it ends by its term.
  private func dropUnapproved() {
    var changed = false
    for index in records.indices where records[index].phase != .revoked && !isApproved(records[index]) {
      if records[index].phase == .active { records[index].reported = false }
      records[index].phase = .revoked
      troubled.remove(records[index].binding)
      changed = true
    }
    guard changed else { return }
    records.removeAll { $0.phase == .revoked && $0.reported }
    save()
  }

  private func isFresh(_ binding: String) -> Bool {
    refreshed[binding].map { now().timeIntervalSince($0) < Self.refreshInterval } ?? false
  }

  /// Whether `turnOn` is still working on `binding`.
  private func isTurningOn(_ binding: String) -> Bool {
    record(binding).map { $0.phase == .revoking && turningOn[$0.device] != nil } ?? true
  }

  /// The push service will deliver nothing more to `binding`: the record goes once the daemon knows it too.
  private func confirmRevoked(_ binding: String) {
    if record(binding)?.reported == true { remove(binding) } else { change(binding) { $0.phase = .revoked } }
  }

  private func record(_ binding: String) -> RemoteSubscription? { records.first { $0.binding == binding } }

  private func change(_ binding: String, _ change: (inout RemoteSubscription) -> Void) {
    guard let index = records.firstIndex(where: { $0.binding == binding }) else { return }
    change(&records[index])
    save()
  }

  private func syncRelay(_ binding: String, key: Data) async {
    guard let record = record(binding), record.phase != .revoked, isApproved(record),
      let relay = services?.relay(record.service.origin, key)
    else { return }
    switch record.phase {
    case .revoking:
      do throws(RelayFailure) {
        switch try await relay.revoke(binding: binding) {
        case .revoked: confirmRevoked(binding)
        case .expired: remove(binding)
        }
      } catch {
        switch error {
        case .unknownBinding, .revoked: confirmRevoked(binding)
        case .expired: remove(binding)
        default: break
        }
      }
    case .active:
      guard let token else {
        troubled.insert(binding)
        return
      }
      guard !isFresh(binding), !hasLeft(record) else { return }
      do throws(RelayFailure) {
        let state = try await refresh(record, token: token, relay: relay)
        // Turned off, or given another token, while the service was asked.
        guard self.record(binding)?.phase == .active else { return }
        change(binding) {
          $0.generation = max($0.generation, state.generation)
          $0.expiresAt = state.expiresAt
          $0.reported = false
        }
        guard token == self.token else { return }
        refreshed[binding] = now()
        troubled.remove(binding)
      } catch {
        switch error {
        // The binding ended at the service, by the daemon's side or by its term. It takes a new consent.
        case .revoked, .expired, .unknownBinding: remove(binding)
        default: if self.record(binding)?.phase == .active { troubled.insert(binding) }
        }
      }
    case .revoked: break
    }
  }

  private func refresh(_ record: RemoteSubscription, token: PushToken, relay: any RemoteRelay)
    async throws(RelayFailure) -> RelayBinding
  {
    do throws(RelayFailure) {
      return try await relay.refresh(binding: record.binding, generation: record.generation, token: token)
    } catch {
      guard error == .staleGeneration else { throw error }
    }
    let generation = try await relay.generation(of: record.binding)
    return try await relay.refresh(binding: record.binding, generation: generation, token: token)
  }

  private func syncHost(_ binding: String) async {
    guard let record = record(binding), !record.reported, let host = services?.host,
      let client = client(record.device), client.isConnected
    else { return }
    guard host.capability(of: client) != nil else {
      // A daemon that no longer supports it sends nothing, and does not know the request either.
      if record.phase == .revoked { remove(binding) } else { change(binding) { $0.reported = true } }
      return
    }
    switch record.phase {
    case .active:
      let state = RelayBinding(generation: record.generation, expiresAt: record.expiresAt)
      guard let answer = try? await host.report(client, binding: binding, state: state),
        let current = self.record(binding), current.phase == .active,
        current.generation == record.generation, current.expiresAt == record.expiresAt
      else { return }
      change(binding) { $0.reported = true }
      switch answer {
      case .active(let ready):
        // A refresh that still fails keeps it degraded whatever the daemon says.
        if ready && isFresh(binding) { troubled.remove(binding) } else { troubled.insert(binding) }
      case .needsToken:
        // Registers and refreshes again, which gives a new generation even for the same token. Not at once after a
        // refresh that did not help, or it would repeat without end.
        let settled = refreshed[binding].map { now().timeIntervalSince($0) >= Self.retryInterval } ?? false
        self.token = nil
        refreshed[binding] = nil
        troubled.insert(binding)
        if settled { sync() }
      case .ended: remove(binding)
      case .unknown:
        // Nothing sends to it any more, so local notifications take over, and the service gives the token up.
        change(binding) { $0.phase = .revoking }
        troubled.remove(binding)
        sync()
      case .unrecognized: troubled.insert(binding)
      }
    case .revoking, .revoked:
      guard (try? await host.unbind(client, binding: binding)) != nil else { return }
      if self.record(binding)?.phase == .revoked { remove(binding) } else { change(binding) { $0.reported = true } }
    }
  }

  private func remove(_ binding: String) {
    records.removeAll { $0.binding == binding }
    troubled.remove(binding)
    refreshed[binding] = nil
    save()
  }
}
