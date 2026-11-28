import Foundation

/// The key of one saved device, lent to a device just added for its first sign-in: the same account, on the machine
/// whose host key is pinned for the lender. Only who lends it is held, in memory: the private key stays in the lender's
/// slot of the key store, is read there as it is used, and is never stored for the borrower. The borrower's record
/// names no lender, and later connections use its own key or the secret it was saved to sign in with.
public struct BorrowedKey: Equatable, Sendable {
  /// The device whose key it is.
  public let lender: Device.ID
  /// The lender's name, as the user is told of it.
  public let name: String
  /// The account the lender's key was accepted for.
  public let user: String
  /// The host key pinned for the lender: no other machine is sent the key.
  public let fingerprint: String

  /// Why a device cannot borrow the key.
  public enum Misfit: Equatable, Sendable {
    /// It names another account.
    case account
    /// It was given another host key (by its connection details).
    case hostKey
  }

  /// Why `device` cannot borrow the key, as far as its fields tell; nil where they do not rule it out.
  public func misfit(for device: Device) -> Misfit? {
    if device.user != user { return .account }
    if let pinned = device.fingerprint, !Fingerprint.same(pinned, fingerprint) { return .hostKey }
    return nil
  }

  /// Whether `device`, the lender as it is saved now, still lends this key.
  public func isLent(by device: Device?) -> Bool {
    guard let now = device?.lendableKey else { return false }
    return now.lender == lender && now.user == user && Fingerprint.same(now.fingerprint, fingerprint)
  }
}

extension Device {
  /// The device's key as another device may borrow it: for the account and the host key a sign-in with it was last
  /// accepted with (`DeviceKeyRecord.accepted`), whose address says nothing about where the borrower connects. Nil
  /// unless the device signs in with its key and that host key is the one pinned for it.
  public var lendableKey: BorrowedKey? {
    guard authentication == .deviceKey, keyIsForPinnedHost, let accepted = deviceKey.accepted, accepted.user == user,
      let known = accepted.fingerprint, let fingerprint, Fingerprint.same(fingerprint, known)
    else { return nil }
    return BorrowedKey(lender: id, name: displayName, user: accepted.user, fingerprint: known)
  }
}

/// Why a borrowed key was not used, or not to the end. The loan is over with each of them.
public enum BorrowedKeyFailure: Equatable, Sendable {
  /// The machine is not the lender's: the key was not sent.
  case otherHost(expected: String, actual: String)
  /// The host refused the key for the account.
  case refused(detail: String)
  /// The lender was changed or removed, or its key is gone.
  case lenderChanged
}

/// The loans that are over, by the borrower, shared by the links of one key store: a link that takes over from one
/// that ended its loan learns it from here at once, and does not use the lender's key again. A borrower is a device
/// just added, which has one loan at most.
public final class EndedLoans: @unchecked Sendable {
  private let lock = NSLock()
  private var borrowers: Set<Device.ID> = []

  public init() {}

  func end(_ borrower: Device.ID) { _ = lock.withLock { borrowers.insert(borrower) } }
  func isOver(_ borrower: Device.ID) -> Bool { lock.withLock { borrowers.contains(borrower) } }
}

/// How the loan of a key ended.
public enum BorrowingEnd: Equatable, Sendable {
  /// The device signs in with its own key, the user declined one, or the loan failed (`LinkFailure.borrowedKey`).
  case over
  /// The user agreed to a key of the device's own, or could not be asked, and none was added. `lineMayRemain`: its line
  /// may be on the host all the same, so its private key is kept.
  /// `lock`: another change kept it out.
  case keyNotAdded(lineMayRemain: Bool, lock: KeyFileLock? = nil)
}
