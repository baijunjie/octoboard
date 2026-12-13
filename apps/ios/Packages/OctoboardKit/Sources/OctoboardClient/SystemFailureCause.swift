import Foundation

/// The cause a failure's system text names, as the desktop reads it to choose a failure's sentence and remedy
/// (`environmentRecovery` in `packages/ui/src/errors/errorRecovery.ts`): the disk is full, access was denied, or
/// neither. Read from two places: an error this device's own system raised (writing a downloaded copy, `init(_:)`), and
/// a daemon failure's text, which the daemon's host wrote (`init(daemon:)`). Either way it words a failure the app has
/// no sentence of its own for: by `summaryKey`, then the remedy `remedyKey` names.
public enum SystemFailureCause: Equatable, Sendable {
  case diskSpace
  case access
  case other

  /// The cause `error` names, its underlying errors included.
  public init(_ error: any Error) {
    var current: NSError? = error as NSError
    var seen = 0
    while let error = current, seen < 8 {
      if let cause = Self.cause(of: error) {
        self = cause
        return
      }
      current = error.userInfo[NSUnderlyingErrorKey] as? NSError
      seen += 1
    }
    self = .other
  }

  private static func cause(of error: NSError) -> SystemFailureCause? {
    switch (error.domain, error.code) {
    case (NSPOSIXErrorDomain, 28), (NSPOSIXErrorDomain, 69): .diskSpace
    case (NSPOSIXErrorDomain, 13), (NSPOSIXErrorDomain, 1), (NSPOSIXErrorDomain, 30): .access
    case (NSCocoaErrorDomain, NSFileWriteOutOfSpaceError): .diskSpace
    case (NSCocoaErrorDomain, NSFileWriteNoPermissionError), (NSCocoaErrorDomain, NSFileWriteVolumeReadOnlyError):
      .access
    default: nil
    }
  }

  /// The operating-system error numbers the desktop reads a cause from in a daemon failure, and the cause each names
  /// (`ERRNO_RECOVERY` in `errorRecovery.ts`).
  private static let errnoCauses: [String: SystemFailureCause] = [
    "28": .diskSpace, "13": .access, "1": .access, "30": .access,
  ]

  /// The cause the system's text in a daemon failure names (the desktop's `environmentRecovery`, as it reads a
  /// daemon's failure): its `errno` param, else the first `(os error N)` signature in each of its `detail`, its
  /// `reason` and its message, in that order, whose number names one; `other` where none does.
  public init(daemon error: DaemonError) {
    if let errno = error.params["errno"], let cause = Self.errnoCauses[errno] {
      self = cause
      return
    }
    for text in [error.params["detail"], error.params["reason"], error.message].compactMap({ $0 }) {
      if let number = Self.osErrorNumber(in: text), let cause = Self.errnoCauses[number] {
        self = cause
        return
      }
    }
    self = .other
  }

  /// The number of the first `(os error N)` signature in `text`, as Rust's I/O errors end; nil with none.
  private static func osErrorNumber(in text: String) -> String? {
    guard let range = text.range(of: #"\(os error [0-9]+\)"#, options: .regularExpression) else { return nil }
    return String(text[range].filter { ("0"..."9").contains($0) })
  }

  /// The shared key of the sentence a failure of this cause opens with where the app has none of its own (the
  /// desktop's `uncataloguedSummaryKey`): "The disk is full.", "Access was denied.", else "Something unexpected went
  /// wrong."
  public var summaryKey: String {
    switch self {
    case .diskSpace: "error.systemFailure.diskSpace"
    case .access: "error.systemFailure.access"
    case .other: "error.unexpected.summary"
    }
  }

  /// The shared key of the remedy the desktop's alert gives a failure of this cause (`RecoveryGuidance`); nil for
  /// `other`, an unexpected failure, whose alert asks for an Issue report instead.
  public var remedyKey: String? {
    switch self {
    case .diskSpace: "error.recovery.diskSpace"
    case .access: "error.recovery.access"
    case .other: nil
    }
  }
}
