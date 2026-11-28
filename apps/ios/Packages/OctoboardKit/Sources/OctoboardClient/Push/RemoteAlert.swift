import Foundation

/// What a remote alert announces: the four events the daemon's own notification settings choose, by the names the
/// payload carries.
public enum RemoteAlertKind: String, CaseIterable, Codable, Sendable {
  case waiting
  case runFailed = "run_failed"
  case runConditionNotMet = "run_condition_not_met"
  case runStarted = "run_started"
}

/// A remote alert as it reaches the phone: its kind and two opaque identifiers. It names no session, task, project or
/// device, grants nothing and asks for no action; the daemon says what it was about once the app has reached it again.
public struct RemoteAlert: Equatable, Hashable, Sendable {
  public var binding: String
  public var occurrence: String
  public var kind: RemoteAlertKind

  public init(binding: String, occurrence: String, kind: RemoteAlertKind) {
    self.binding = binding
    self.occurrence = occurrence
    self.kind = kind
  }

  /// The alert a notification's payload carries, nil when it is no remote alert or not one this build reads.
  public init?(userInfo: [AnyHashable: Any]) {
    guard let fields = userInfo[Self.payloadKey] as? [String: Any], fields["v"] as? Int == 1,
      let binding = fields["binding"] as? String, Self.isOpaqueID(binding),
      let occurrence = fields["occurrence"] as? String, Self.isOpaqueID(occurrence),
      let kind = (fields["kind"] as? String).flatMap(RemoteAlertKind.init)
    else { return nil }
    self.init(binding: binding, occurrence: occurrence, kind: kind)
  }

  /// What the payload holds the alert under. A payload with it that does not parse is a remote alert all the same, to
  /// be dropped.
  public static let payloadKey = "octoboard"

  /// Whether `id` can be an identifier the service made, so that a malformed payload is dropped before it is used.
  static func isOpaqueID(_ id: String) -> Bool {
    (1...128).contains(id.utf8.count)
      && id.utf8.allSatisfy { byte in
        switch byte {
        case UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
          UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "-"), UInt8(ascii: "_"):
          true
        default: false
        }
      }
  }
}

/// The APNs token of this installation, held in memory only: every launch registers again for it. It prints as a
/// placeholder, so that no log, error or test failure carries it.
public struct PushToken: Equatable, Sendable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public let bytes: Data

  public init(_ bytes: Data) { self.bytes = bytes }

  public var description: String { "<push token>" }
  public var debugDescription: String { description }
  public var customMirror: Mirror { Mirror(self, children: [:]) }
}
