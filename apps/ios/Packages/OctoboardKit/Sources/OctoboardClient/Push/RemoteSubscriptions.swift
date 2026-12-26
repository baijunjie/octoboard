import CryptoKit
import Foundation
import Observation
import OctoboardProtocol

/// One device's binding as the phone keeps it: opaque names and dates, never the push token.
struct RemoteSubscription: Codable, Equatable {
  enum Phase: String, Codable {
    /// Enrolled and known to the daemon.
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
  var account: Data?
  var limitedUntil: Date?
}

/// System notification permission and a matching service on a connected device authorize enrollment.
/// Disconnecting preserves a binding. Losing permission invalidates all attempts and starts revocation.
/// An unconfirmed revocation stays on disk until the service confirms it or its term ends.
///
/// One task at a time brings the bindings up to date (`sync`), so answers of two rounds never cross.
@MainActor
@Observable
public final class RemoteSubscriptions {
  private(set) var records: [RemoteSubscription] {
    didSet {
      for old in oldValue where !records.contains(where: { $0.binding == old.binding }) {
        remember(old)
      }
    }
  }
  @ObservationIgnored private var reporting: String?
  @ObservationIgnored private var arrivals: [CheckedContinuation<Void, Never>] = []
  private var allowed: Bool?
  private var connections: [String] = []
  private var pending: [String] = []
  @ObservationIgnored private var stopObserving: [String: @MainActor () -> Void] = [:]
  private var failures: [String: Int] = [:]
  @ObservationIgnored private var retries: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private let accountID: @MainActor (String) -> Data?
  @ObservationIgnored private let sameAccount: @MainActor (String, String) -> Bool
  @ObservationIgnored private let sleep: (@Sendable (Duration) async throws -> Void)?
  /// Invalidated on a move, removal or permission change.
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
  @ObservationIgnored private(set) var syncing: Task<Void, Never>?
  @ObservationIgnored private var syncAgain = false

  private static let storageKey = "remoteNotifications"

  /// `client` finds the connected client of a device.
  public init(
    services: RemoteNotificationServices?, storage: any ClientSettingsStorage,
    now: @escaping @MainActor () -> Date = { .now },
    accountID: @escaping @MainActor (String) -> Data? = { _ in nil },
    sameAccount: @escaping @MainActor (String, String) -> Bool = { $0 == $1 },
    sleep: (@Sendable (Duration) async throws -> Void)? = nil,
    client: @escaping @MainActor (String) -> DeviceClient?
  ) {
    self.services = services?.approved.isEmpty == false ? services : nil
    self.accountID = accountID
    self.sameAccount = sameAccount
    self.sleep = sleep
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

  public func isDegraded(_ device: String) -> Bool {
    if let record = active(device) { return limited(record) || troubled.contains(record.binding) }
    return failures[device] != nil && offer(for: device) != nil && !delivers(device)
  }

  public func checkStatus() async {
    for record in records where isActive(record) { await checkStatus(of: record.device) }
  }

  /// Whether `device`'s events reach this phone as remote alerts, and so as nothing else. It holds while sending is
  /// degraded too: a missed alert is preferred to one shown twice, or to one its daemon's settings left out.
  public func delivers(_ device: String) -> Bool {
    if active(device) != nil { return true }
    // A snapshot can announce a wait before the client counts as connected.
    guard let client = client(device), client.store.hasSnapshot, let service = services?.host.capability(of: client)
    else { return false }
    return records.contains { $0.service == service && isActive($0) && sameAccount(device, $0.device) }
  }

  /// Until activation, keep one connected address responsible for the local notification.
  public func suppressesLocal(_ device: String) -> Bool {
    if delivers(device) && !records.contains(where: { isActive($0) && limited($0) && sameAccount(device, $0.device) }) {
      return true
    }
    guard let client = client(device), let service = services?.host.capability(of: client),
      services?.approved.contains(service) == true
    else { return false }
    for id in connections {
      if id == device {
        if client.isConnected { return false }
        continue
      }
      if sameAccount(id, device), offer(for: id) == service { return true }
    }
    return false
  }

  /// A tag on the event is also an activation confirmation for that occurrence. It can
  /// arrive before the report reply or survive a dropped connection and a pending revoke.
  public func presentsLocally(_ device: String, observation: ControlOutput.PushObservation?) -> Bool {
    guard let services, let observation, let client = client(device),
      let service = services.host.capability(of: client), services.approved.contains(service)
    else { return !suppressesLocal(device) }
    let current = records.filter { $0.service == service && matches(device, $0.device, $0.account) }.map(\.binding)
    let retired = history().filter { $0.service == service && matches(device, $0.device, $0.account) }.map(\.binding)
    for binding in current + retired {
      let bytes = Data("\(observation.occurrence)\n\(binding)".utf8)
      let tag = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
      if observation.tags.contains(tag) { return false }
    }
    return claim(device, observation.occurrence, tapped: false)
  }

  // An offline banner leaves no receipt on the phone. A later snapshot can still
  // carry that wait after expiry or revocation. These IDs never authorize a tap.
  private struct Retired: Codable {
    let device: String
    let binding: String
    let service: RemoteCapability
    let date: Date
    let account: Data?
  }

  private func history() -> [Retired] {
    let entries =
      storage.data(forKey: "retiredPushBindings").flatMap {
        try? JSONDecoder().decode([Retired].self, from: $0)
      } ?? []
    return entries.filter { now().timeIntervalSince($0.date) < Self.longestTerm }
  }

  private func remember(_ record: RemoteSubscription) {
    var entries = history()
    entries.append(
      Retired(
        device: record.device, binding: record.binding, service: record.service, date: now(), account: record.account))
    storage.set(try? JSONEncoder().encode(Array(entries.suffix(128))), forKey: "retiredPushBindings")
  }

  public func presentsRemotely(_ alert: RemoteAlert) async -> Bool {
    // The daemon can send before the SSH reply. Only wait for this exact report.
    if reporting == alert.binding {
      await withCheckedContinuation { arrivals.append($0) }
    }
    guard let device = device(of: alert.binding) else { return false }
    return claim(device, alert.occurrence, tapped: false)
  }

  public func followsTap(on device: String, occurrence: String) -> Bool {
    claim(device, occurrence, tapped: true)
  }

  private struct Receipt: Codable {
    let device: String
    let occurrence: String
    let tapped: Bool
    let date: Date
    let account: Data?
  }

  private func matches(_ first: String, _ second: String, _ account: Data?) -> Bool {
    if let account, let current = accountID(first) { return account == current }
    return first == second || sameAccount(first, second)
  }

  /// A tap and presentation are independent. Claim before any asynchronous lookup so
  /// concurrent callbacks cannot both present. Only opaque IDs survive a relaunch.
  private func claim(_ device: String, _ occurrence: String, tapped: Bool) -> Bool {
    let key = "notificationReceipts"
    let date = now()
    var receipts = storage.data(forKey: key).flatMap { try? JSONDecoder().decode([Receipt].self, from: $0) } ?? []
    receipts.removeAll { date.timeIntervalSince($0.date) >= 24 * 60 * 60 }
    guard
      !receipts.contains(where: {
        $0.occurrence == occurrence && matches(device, $0.device, $0.account) && ($0.tapped == tapped || !tapped)
      })
    else { return false }
    receipts.append(
      Receipt(device: device, occurrence: occurrence, tapped: tapped, date: date, account: accountID(device)))
    storage.set(try? JSONEncoder().encode(Array(receipts.suffix(1024))), forKey: key)
    return true
  }

  /// Report through a connected alias only for the same verified account and push service.
  /// The original device stays the sole destination for a tap.
  private func link(for record: RemoteSubscription) -> DeviceClient? {
    if let direct = client(record.device), direct.isConnected { return direct }
    for id in connections where sameAccount(id, record.device) && offer(for: id) == record.service {
      return client(id)
    }
    return nil
  }

  /// The device a binding belongs to while it is on; nil for one turned off or never made here.
  public func device(of binding: String) -> String? {
    records.first { $0.binding == binding && isActive($0) }?.device
  }

  /// General settings checks delivery while visible. A reply for a binding replaced meanwhile has no effect.
  private func checkStatus(of device: String) async {
    guard let record = active(device), record.reported, let client = link(for: record),
      let host = services?.host, host.capability(of: client) == record.service,
      let answer = try? await host.status(client, binding: record.binding),
      active(device) == record
    else { return }
    apply(answer, to: record.binding)
  }

  private func limited(_ record: RemoteSubscription) -> Bool {
    record.limitedUntil.map { $0 > now() } ?? false
  }

  // A quota update can arrive without a pending request. It applies only to this verified
  // account's binding. Persist the cutoff so a reconnect snapshot also uses local delivery.
  private func observeLimits(_ device: String) {
    stopObserving.removeValue(forKey: device)?()
    guard let client = client(device) else { return }
    let token = client.addObserver { [weak self] event in
      guard let self, case .pushBinding(let reply) = event, let milliseconds = reply.limitedUntil,
        let record = self.record(reply.binding), self.sameAccount(device, record.device),
        self.offer(for: device) == record.service
      else { return }
      let until = Date(timeIntervalSince1970: Double(milliseconds) / 1000)
      guard until > self.now(), until.timeIntervalSince(self.now()) <= 86_700,
        record.limitedUntil != until
      else { return }
      self.change(reply.binding) { $0.limitedUntil = until }
    }
    stopObserving[device] = { [weak client] in client?.removeObserver(token) }
  }

  // MARK: - Changes

  /// Until the daemon confirms activation, local delivery continues. Keep a provisional revocation
  /// across interruption so an unanswered enrollment cannot strand a binding.
  private func enroll(_ device: String, capability: RemoteCapability, attempt: UUID) async -> Bool {
    guard let services, let client = client(device), allowed == true else { return false }
    guard await currentToken() != nil, let key = installationKey(),
      let installation = SignedRelay.publicKey(of: key), let relay = services.relay(capability.origin, key),
      turningOn[device] == attempt, offer(for: device) == capability,
      let grant = await pair(client, installation: installation, device: device, attempt: attempt),
      grant.capability == capability,
      RemoteAlert.isOpaqueID(grant.binding), record(grant.binding) == nil, turningOn[device] == attempt,
      offer(for: device) == capability, let token
    else { return false }
    let binding = grant.binding
    records.append(
      RemoteSubscription(
        device: device, service: capability, binding: binding, generation: 0,
        expiresAt: now().addingTimeInterval(Self.longestTerm), phase: .revoking, account: accountID(device)))
    save()
    let state: RelayBinding
    do throws(RelayFailure) {
      state = try await relay.enroll(binding: binding, token: token)
    } catch {
      if case .unavailable(let delay?) = error { deferEnrollment(device, attempt: attempt, seconds: delay) }
      return false
    }
    change(binding) {
      $0.generation = state.generation
      $0.expiresAt = state.expiresAt
    }
    reporting = binding
    defer {
      reporting = nil
      for arrival in arrivals { arrival.resume() }
      arrivals.removeAll()
    }
    guard turningOn[device] == attempt, offer(for: device) == capability else { return false }
    let report: RemoteBindingState
    do throws(RemoteHostUnavailable) {
      report = try await services.host.report(client, binding: binding, state: state)
    } catch {
      if let delay = error.retryAfter { deferEnrollment(device, attempt: attempt, seconds: delay) }
      return false
    }
    guard case .active(let ready) = report,
      turningOn[device] == attempt, offer(for: device) == capability, record(binding) != nil
    else { return false }
    // Enrolling revoked this installation's earlier bindings of the same daemon.
    records.removeAll { $0.device == device && $0.service == capability && $0.binding != binding }
    change(binding) {
      $0.phase = .active
      $0.reported = true
    }
    if token == self.token { refreshed[binding] = now() } else { syncAgain = true }
    if !ready { troubled.insert(binding) }
    return true
  }

  private func pair(_ client: DeviceClient, installation: String, device: String, attempt: UUID) async -> RemoteGrant? {
    guard let host = services?.host else { return nil }
    do throws(RemoteHostUnavailable) {
      return try await host.pair(client, installation: installation)
    } catch {
      if let delay = error.retryAfter { deferEnrollment(device, attempt: attempt, seconds: delay) }
      return nil
    }
  }

  private func deferEnrollment(_ device: String, attempt: UUID, seconds: Int) {
    guard turningOn[device] == attempt else { return }
    turningOn[device] = nil
    failures[device] = nil
    retryEnrollment(device, after: .seconds(min(86400, max(1, seconds))))
  }

  private func retryEnrollment(_ device: String, after delay: Duration) {
    retries[device] = Task { [weak self, sleep] in
      do {
        if let sleep { try await sleep(delay) } else { try await Task.sleep(for: delay) }
      } catch { return }
      guard !Task.isCancelled, let self else { return }
      self.retries[device] = nil
      guard self.allowed == true, self.offer(for: device) != nil else { return }
      self.pending.append(device)
      self.sync()
    }
  }

  private func cancel(_ device: String) {
    pending.removeAll { $0 == device }
    turningOn[device] = nil
    retries.removeValue(forKey: device)?.cancel()
    failures[device] = nil
  }

  /// `device` was removed, or now names another account or machine: it is turned off, and there is no daemon left to
  /// tell.
  public func forget(_ device: String) {
    stopObserving.removeValue(forKey: device)?()
    connections.removeAll { $0 == device }
    cancel(device)
    revoke { $0.device == device }
    for index in records.indices where records[index].device == device { records[index].reported = true }
    records.removeAll { $0.device == device && $0.phase == .revoked }
    save()
  }

  /// A first read can race the initial snapshot. Once denied, only a later connection can enroll.
  public func becameActive(allowed: Bool) {
    self.allowed = allowed
    if !allowed {
      pending.removeAll()
      turningOn.removeAll()
      for task in retries.values { task.cancel() }
      retries.removeAll()
      failures.removeAll()
      token = nil
      revoke { _ in true }
    }
    sync()
  }

  public func connected(_ device: String) {
    guard services != nil else { return }
    observeLimits(device)
    dropChangedServices()
    // Keep an already connected alias responsible for local delivery during and after a reconnect.
    connections.removeAll { $0 == device }
    connections.append(device)
    turningOn[device] = nil
    for record in records
    where isActive(record)
      && (record.device == device || (sameAccount(device, record.device) && offer(for: device) == record.service))
    {
      change(record.binding) { $0.reported = false }
    }
    if allowed != false, offer(for: device) != nil {
      if !delivers(device), retries[device] == nil, !pending.contains(device) {
        failures[device] = nil
        pending.append(device)
      }
    } else {
      cancel(device)
    }
    sync()
  }

  /// Serialize addresses of the same verified account. Retry quietly at most five times per connection.
  private func enrollPending() async {
    while allowed == true, !pending.isEmpty {
      let device = pending.removeFirst()
      guard let capability = offer(for: device), !delivers(device) else { continue }
      let attempt = UUID()
      turningOn[device] = attempt
      let enrolled = await enroll(device, capability: capability, attempt: attempt)
      if !enrolled, records.contains(where: { $0.device == device && $0.phase == .revoking }) { syncAgain = true }
      guard turningOn.removeValue(forKey: device) == attempt else { continue }
      if enrolled {
        failures[device] = nil
        for alias in connections where alias != device && sameAccount(device, alias) && offer(for: alias) == capability
        {
          cancel(alias)
        }
      } else {
        guard allowed == true, offer(for: device) == capability else { continue }
        let count = (failures[device] ?? 0) + 1
        failures[device] = count
        guard count <= 5 else { continue }
        retryEnrollment(device, after: .seconds(5 << (count - 1)))
      }
    }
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
    record.phase == .active && record.expiresAt > now() && isApproved(record) && !hasLeft(record)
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

  public func received(_ replacement: PushToken) {
    guard allowed == true, token != replacement, services != nil else { return }
    token = replacement
    refreshed.removeAll()
    sync()
  }

  private func currentToken() async -> PushToken? {
    if let token { return token }
    guard let registered = await services?.registrar.register() else { return nil }
    guard allowed == true else { return nil }
    if token == nil {
      token = registered
      refreshed.removeAll()
    }
    return token
  }

  // MARK: - Bringing the bindings up to date

  private func sync() {
    guard services != nil, allowed != nil, !records.isEmpty || !pending.isEmpty else { return }
    syncAgain = true
    guard syncing == nil else { return }
    syncing = Task { [weak self] in
      while let self, self.syncAgain {
        self.syncAgain = false
        if !self.records.isEmpty { await self.syncOnce() }
        await self.enrollPending()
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
    for binding in records.map(\.binding) {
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
        // The binding ended at the service, by the daemon's side or by its term. A later connection can enroll again.
        case .revoked, .expired, .unknownBinding: remove(binding)
        default: if self.record(binding)?.phase == .active { troubled.insert(binding) }
        }
      }
    case .revoked: break
    }
  }

  private func canRefresh(_ record: RemoteSubscription, token: PushToken) -> Bool {
    allowed == true && self.token == token && active(record.device)?.binding == record.binding
  }

  private func refresh(_ record: RemoteSubscription, token: PushToken, relay: any RemoteRelay)
    async throws(RelayFailure) -> RelayBinding
  {
    do throws(RelayFailure) {
      return try await relay.refresh(binding: record.binding, generation: record.generation, token: token)
    } catch {
      guard error == .staleGeneration else { throw error }
    }
    guard canRefresh(record, token: token) else { throw RelayFailure.unanswered }
    let generation = try await relay.generation(of: record.binding)
    guard canRefresh(record, token: token) else { throw RelayFailure.unanswered }
    return try await relay.refresh(binding: record.binding, generation: generation, token: token)
  }

  private func syncHost(_ binding: String) async {
    guard let record = record(binding), !record.reported, let host = services?.host,
      let client = link(for: record)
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
      apply(answer, to: binding)
    case .revoking, .revoked:
      guard (try? await host.unbind(client, binding: binding)) != nil else { return }
      if self.record(binding)?.phase == .revoked { remove(binding) } else { change(binding) { $0.reported = true } }
    }
  }

  private func apply(_ answer: RemoteBindingState, to binding: String) {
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
  }

  private func remove(_ binding: String) {
    records.removeAll { $0.binding == binding }
    troubled.remove(binding)
    refreshed[binding] = nil
    save()
  }
}
