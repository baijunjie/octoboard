import Foundation

/// A push service, by everything that tells it from another. A daemon names the one it was configured with; one that
/// names none, an older one included, does not support remote notifications.
public struct RemoteCapability: Codable, Equatable, Sendable {
  public var origin: String
  public var topic: String
  public var environment: PushEnvironment

  public init(origin: String, topic: String, environment: PushEnvironment) {
    self.origin = origin
    self.topic = topic
    self.environment = environment
  }
}

public enum PushEnvironment: String, Codable, Sendable { case sandbox, production }

/// A daemon's permission for one installation to enroll, good for a few minutes and for its key alone.
public struct RemoteGrant: Equatable, Sendable {
  public var capability: RemoteCapability
  public var binding: String

  public init(capability: RemoteCapability, binding: String) {
    self.capability = capability
    self.binding = binding
  }
}

/// Where a binding stands at the daemon that sends to it.
public enum RemoteBindingState: Equatable, Sendable {
  /// The daemon sends to it; `ready` is false while sending is degraded or halted.
  case active(ready: Bool)
  /// APNs refused the token, and the daemon waits for a newer generation.
  case needsToken
  /// It was revoked or expired.
  case ended
  /// The daemon holds no such binding, say because its data was cleared.
  case unknown
  /// A state this build does not know, which decides nothing.
  case unrecognized
}

/// What an alert was about, as the daemon that sent it says. A wait that ended meanwhile still names its session: a tap
/// opens it, and an alert for it stays quiet while it is on screen.
public enum RemoteTarget: Equatable, Sendable {
  case session(String)
  case task(String)
  /// The session was archived or deleted, or the task deleted.
  case gone
  /// The daemon does not know the alert, or no longer keeps it.
  case unknown
}

/// A daemon that could not be asked, or did not answer; the request can be made again once it is connected.
public struct RemoteHostUnavailable: Error, Equatable, Sendable {
  public var retryAfter: Int?
  public init(retryAfter: Int? = nil) { self.retryAfter = retryAfter }
}

/// What the app asks a connected daemon about remote notifications, over the device's own SSH connection
/// (`DaemonRemoteHost`).
@MainActor
public protocol RemoteNotificationHost: AnyObject {
  /// The push service the client's last snapshot names, nil when it names none. It is asked about only once there is a
  /// snapshot, and while the client reconnects too.
  func capability(of client: DeviceClient) -> RemoteCapability?
  func pair(_ client: DeviceClient, installation: String) async throws(RemoteHostUnavailable) -> RemoteGrant
  /// Reports an enrollment, a refresh or, after connecting, what the app holds. The daemon sends to a binding only
  /// after its first report.
  func report(_ client: DeviceClient, binding: String, state: RelayBinding) async throws(RemoteHostUnavailable)
    -> RemoteBindingState
  func status(_ client: DeviceClient, binding: String) async throws(RemoteHostUnavailable) -> RemoteBindingState
  /// Tells the daemon to stop sending, which it does at once.
  func unbind(_ client: DeviceClient, binding: String) async throws(RemoteHostUnavailable)
  func resolve(_ client: DeviceClient, alert: RemoteAlert) async throws(RemoteHostUnavailable) -> RemoteTarget
}

/// Registers this installation with APNs. It needs the push entitlement.
@MainActor
public protocol PushRegistrar: AnyObject {
  var topic: String { get }
  var environment: PushEnvironment { get }
  /// The token of this launch; nil when the registration failed.
  func register() async -> PushToken?
}

/// Everything remote notifications need from outside; an app without it has no remote notifications.
public struct RemoteNotificationServices {
  /// The push services this build trusts, named by the app itself. A daemon only chooses among them: one it names that
  /// is not here, by origin, topic and environment alike, is neither offered nor sent anything. With none here,
  /// remote notifications are off.
  public var approved: [RemoteCapability]
  public var host: any RemoteNotificationHost
  public var registrar: any PushRegistrar
  public var keys: any InstallationKeyStore
  /// The approved push service at `origin`, signed to with the installation's key; nil for an origin that cannot be
  /// used.
  public var relay: @MainActor (_ origin: String, _ key: Data) -> (any RemoteRelay)?

  public init(
    approved: [RemoteCapability], host: any RemoteNotificationHost, registrar: any PushRegistrar,
    keys: any InstallationKeyStore,
    relay: @escaping @MainActor (_ origin: String, _ key: Data) -> (any RemoteRelay)?
  ) {
    self.approved = approved
    self.host = host
    self.registrar = registrar
    self.keys = keys
    self.relay = relay
  }
}
