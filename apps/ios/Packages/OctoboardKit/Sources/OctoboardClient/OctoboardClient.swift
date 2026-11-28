import Foundation
import OctoboardProtocol

/// The client state of each connected device: what the daemon publishes, kept in step, and the requests sent to it.
public enum OctoboardClient {}

/// Now, in milliseconds since the epoch, as the protocol's `*_at` fields state an instant.
public func nowMilliseconds() -> Int { Date().epochMilliseconds }
