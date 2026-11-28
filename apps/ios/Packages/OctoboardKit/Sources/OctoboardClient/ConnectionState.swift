import Foundation
import OctoboardTransport

/// Where one device's connection stands, as the interface shows it: the link's state (`LinkState`) together with
/// whether the store holds the daemon's state yet.
public enum ConnectionState: Equatable, Sendable {
  /// Not connected and not trying: before the device is started, or after it was disconnected.
  case idle
  /// The first connection is being opened, and no snapshot has arrived yet.
  case connecting
  /// Connected, with the daemon's state in the store.
  case connected
  /// The connection was lost and is being restored; the store keeps what it last held until the fresh snapshot
  /// replaces it. `problem` is why the last connection ended or the last attempt failed, when known.
  case reconnecting(ConnectionProblem?)
  /// The link stopped on a failure that waiting does not cure; it connects again only on `DeviceClient.retry()`.
  case disconnected(ConnectionProblem)
  /// The daemon speaks another protocol generation; the link does not reconnect.
  case incompatible(daemonGeneration: Int, daemonVersion: String)

  /// Whether the interface offers Try again: once the link stopped, and while it waits out the long pause after a
  /// refusal (a sign-in, host key or owner key refused), as the desktop's reconnect does, so that the user can connect
  /// at once, with a password where one is needed, instead of waiting five minutes. A short wait after an outage
  /// retries by itself.
  public var offersRetry: Bool {
    switch self {
    case .disconnected: true
    case .reconnecting(.link(let failure)?): failure.isRefusal
    default: false
    }
  }
}

/// Why a connection ended or could not be made.
public enum ConnectionProblem: Equatable, Sendable {
  /// The link's own failure.
  case link(LinkFailure)
  /// Nothing was heard from the daemon for the heartbeat's timeout.
  case silent
  /// The connection closed without a failure.
  case closed
}

/// The timings of the client's heartbeat and the clock it keeps them by, which a test replaces to drive the heartbeat
/// by hand.
public struct HeartbeatPolicy: Sendable {
  /// How often the client sends `ping`, so that it hears from the daemon even when nothing else happens.
  public var pingInterval: Duration
  /// How long a connection may stay silent before it counts as lost: the daemon's own 45 seconds.
  public var silenceTimeout: Duration
  /// How the heartbeat waits between its checks.
  public var sleep: @Sendable (Duration) async -> Void
  /// The time the heartbeat reads, for what it has heard and sent last.
  public var now: @Sendable () -> ContinuousClock.Instant

  public init(
    pingInterval: Duration, silenceTimeout: Duration,
    sleep: @escaping @Sendable (Duration) async -> Void = { try? await Task.sleep(for: $0) },
    now: @escaping @Sendable () -> ContinuousClock.Instant = { .now }
  ) {
    self.pingInterval = pingInterval
    self.silenceTimeout = silenceTimeout
    self.sleep = sleep
    self.now = now
  }

  public static let standard = HeartbeatPolicy(pingInterval: .seconds(15), silenceTimeout: .seconds(45))
}
