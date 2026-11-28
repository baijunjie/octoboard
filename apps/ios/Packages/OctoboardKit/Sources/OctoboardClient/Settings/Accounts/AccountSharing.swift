import Foundation
import OctoboardProtocol

/// What an account's Share default configuration switch shows and allows, ported from `AccountSharingSwitch.tsx`: the
/// daemon's `account_sharing` record and the account's own flags decide whether the switch is free, why it is locked,
/// the progress of a change and the warning of one that did not finish.
public struct AccountSharingState: Equatable, Sendable {
  public var account: ControlOutput.Account
  public var record: ControlOutput.AccountSharing?
  /// Whether the daemon's host can make the file links sharing needs; true until the first snapshot says otherwise.
  public var hostCanLink: Bool
  /// A request of this device is out.
  public var busy: Bool

  public init(
    account: ControlOutput.Account, record: ControlOutput.AccountSharing?, hostCanLink: Bool, busy: Bool = false
  ) {
    self.account = account
    self.record = record
    self.hostCanLink = hostCanLink
    self.busy = busy
  }

  public var progress: ControlOutput.SharingProgress? { record?.progress }

  /// What refuses a change now: sessions of the account that run or start, or its being signed in.
  public var inUse: ControlOutput.AccountInUse? {
    guard let held = record?.inUse, held.sessions > 0 || held.signingIn else { return nil }
    return held
  }

  /// Idle sessions a change would end and resume.
  public var idleSessions: Int { record?.idleSessions ?? 0 }

  /// The last change did not finish: it failed, or the daemon stopped while it ran.
  public var isUnfinished: Bool { progress == nil && account.shareDefaultConfigIncomplete }

  /// Why the last change failed, while it did not finish.
  public var failure: ControlOutput.SharingFailure? { isUnfinished ? record?.failure : nil }

  /// The default directory moved, which only turning sharing off and on again mends.
  public var defaultMoved: Bool { failure?.cause == .defaultMoved }

  /// The position the switch shows. After a change that did not finish it shows the position it had before the change,
  /// so turning it asks for the recorded choice once more, which the daemon treats as the retry (a moved default
  /// directory cannot be mended that way, so it shows the recorded choice).
  public var shown: Bool {
    isUnfinished && !defaultMoved && !busy ? !account.shareDefaultConfig : account.shareDefaultConfig
  }

  /// A host that makes no file links only refuses turning sharing on.
  public var blockedByHost: Bool { !hostCanLink && !shown }

  public var isLocked: Bool { busy || progress != nil || inUse != nil || blockedByHost }

  /// Whether a change is under way, on this device or another.
  public var isRunning: Bool { progress != nil || busy }
}
