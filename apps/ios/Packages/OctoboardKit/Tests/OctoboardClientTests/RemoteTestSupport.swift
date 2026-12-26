import Foundation
import OctoboardTestSupport

@testable import OctoboardClient

private typealias F = ProtocolFixtures

let approvedService = RemoteCapability(
  origin: "https://push.example.test", topic: "dev.example.octoboard", environment: .sandbox)

/// A daemon that answers what a test sets, and counts what it is asked.
@MainActor
final class FakeRemoteHost: RemoteNotificationHost {
  var capability: RemoteCapability? = approvedService
  var grants = ["binding-1", "binding-2", "binding-3"]
  var state: RemoteBindingState? = .active(ready: true)
  var target: RemoteTarget? = .session("s1")
  var unbinds = true
  private(set) var paired: [String] = []
  private(set) var reports: [RelayBinding] = []
  private(set) var unbound: [String] = []
  private(set) var resolved: [RemoteAlert] = []
  /// Runs while the daemon is asked, before it answers.
  var whileResolving: () -> Void = {}
  var whilePairing: () -> Void = {}
  var whileReporting: @MainActor () async -> Void = {}

  func capability(of client: DeviceClient) -> RemoteCapability? { capability }

  func pair(_ client: DeviceClient, installation: String) async throws(RemoteHostUnavailable) -> RemoteGrant {
    paired.append(installation)
    whilePairing()
    guard let capability else { throw RemoteHostUnavailable() }
    return RemoteGrant(capability: capability, binding: grants.removeFirst())
  }

  func report(_ client: DeviceClient, binding: String, state: RelayBinding) async throws(RemoteHostUnavailable)
    -> RemoteBindingState
  {
    reports.append(state)
    await whileReporting()
    guard let answer = self.state else { throw RemoteHostUnavailable() }
    return answer
  }

  func status(_ client: DeviceClient, binding: String) async throws(RemoteHostUnavailable) -> RemoteBindingState {
    guard let state else { throw RemoteHostUnavailable() }
    return state
  }
  func unbind(_ client: DeviceClient, binding: String) async throws(RemoteHostUnavailable) {
    guard unbinds else { throw RemoteHostUnavailable() }
    unbound.append(binding)
  }

  func resolve(_ client: DeviceClient, alert: RemoteAlert) async throws(RemoteHostUnavailable) -> RemoteTarget {
    resolved.append(alert)
    whileResolving()
    guard let target else { throw RemoteHostUnavailable() }
    return target
  }
}

/// A push service that answers what a test sets, and keeps what it was asked.
@MainActor
final class FakeRelay: RemoteRelay {
  enum Call: Equatable {
    case enroll(String)
    case refresh(String, Int)
    case status(String)
    case revoke(String)
  }

  private(set) var calls: [Call] = []
  var generation = 1
  var expiresAt = Date(timeIntervalSince1970: 1_800_000_000 + 30 * 86_400)
  var whileChecking: () -> Void = {}
  var whileEnrolling: () -> Void = {}
  var enrollFailure: RelayFailure?
  var refreshFailures: [RelayFailure] = []
  var revokeFailure: RelayFailure?

  func enroll(binding: String, token: PushToken) async throws(RelayFailure) -> RelayBinding {
    calls.append(.enroll(binding))
    whileEnrolling()
    if let enrollFailure { throw enrollFailure }
    return RelayBinding(generation: generation, expiresAt: expiresAt)
  }

  func refresh(binding: String, generation: Int, token: PushToken) async throws(RelayFailure) -> RelayBinding {
    calls.append(.refresh(binding, generation))
    if !refreshFailures.isEmpty { throw refreshFailures.removeFirst() }
    return RelayBinding(generation: self.generation, expiresAt: expiresAt)
  }

  func generation(of binding: String) async throws(RelayFailure) -> Int {
    calls.append(.status(binding))
    whileChecking()
    return generation
  }

  func revoke(binding: String) async throws(RelayFailure) -> RelayRevocation {
    calls.append(.revoke(binding))
    if let revokeFailure { throw revokeFailure }
    return .revoked
  }
}

@MainActor
final class FakeRegistrar: PushRegistrar {
  let topic = approvedService.topic
  let environment = approvedService.environment
  var token: PushToken? = PushToken(Data(repeating: 7, count: 32))
  private(set) var registrations = 0

  func register() async -> PushToken? {
    registrations += 1
    return token
  }
}

final class MemoryInstallationKey: InstallationKeyStore, @unchecked Sendable {
  private let lock = NSLock()
  private var key: Data?

  func load() throws -> Data? { lock.withLock { key } }
  func save(_ key: Data) throws { lock.withLock { self.key = key } }
  func delete() throws { lock.withLock { key = nil } }
}

/// One phone with one connected device "mac", which holds the session "s1", and everything outside it faked.
@MainActor
final class RemotePhone {
  let host = FakeRemoteHost()
  let relay = FakeRelay()
  let registrar = FakeRegistrar()
  let keys = MemoryInstallationKey()
  let storage = MemoryStorage()
  let client: DeviceClient
  let link: ScriptedLink
  var date = Date(timeIntervalSince1970: 1_800_000_000)
  /// Every origin a request was about to go to.
  private(set) var origins: [String] = []
  /// What the subscriptions see as connected.
  var reachable = true

  init() {
    link = ScriptedLink(deviceID: "mac") {
      $0.deliver(
        F.snapshot(
          workspaces: [F.workspace(id: "c1", name: "Work")],
          sessions: [F.session(id: "s1", workspace: "c1", title: "Initial", status: "waiting_user")]))
    }
    client = DeviceClient(id: "mac", name: "Mac", link: link, errors: ErrorCenter(), heartbeat: .idle)
  }

  func connect() async {
    client.start()
    await eventually { self.client.state == .connected }
  }

  func services(approved: [RemoteCapability] = [approvedService]) -> RemoteNotificationServices {
    RemoteNotificationServices(approved: approved, host: host, registrar: registrar, keys: keys) { origin, _ in
      self.origins.append(origin)
      return self.relay
    }
  }

  /// The subscriptions of an app launched now, with what an earlier one stored.
  func launch(approved: [RemoteCapability] = [approvedService]) -> RemoteSubscriptions {
    subscriptions(services(approved: approved))
  }

  func subscriptions(_ services: RemoteNotificationServices?) -> RemoteSubscriptions {
    RemoteSubscriptions(services: services, storage: storage, now: { self.date }) { id in
      id == "mac" && self.reachable ? self.client : nil
    }
  }

  /// Whether no request reached the push service, or was about to.
  var isSilent: Bool { origins.isEmpty && relay.calls.isEmpty }
}

func remoteAlert(
  _ kind: RemoteAlertKind = .waiting, binding: String = "binding-1", occurrence: String = "occurrence-000001"
) -> RemoteAlert {
  RemoteAlert(binding: binding, occurrence: occurrence, kind: kind)
}

extension RemoteSubscriptions {
  /// Drive the same permission and snapshot events as DevicesRoot, waiting for the resulting work.
  func connectWithPermission(_ device: String) async -> Bool {
    becameActive(allowed: true)
    connected(device)
    await syncing?.value
    return delivers(device)
  }
}
