import Foundation

/// How the desktop's alert treats a failure (`ErrorClassification` in `packages/ui/src/errors/errorRecovery.ts`): one
/// the user can act on, with the remedy its alert gives (a name of the desktop's `ErrorRecovery`, worded by
/// `error.recovery.<recovery>` or a provider's own `provider.<id>.<code>.remedy`; `none` for one whose sentence is all
/// there is to it: a cause only, or a notice to acknowledge), or an unexpected one, which the alert asks to report.
public enum ErrorClassification: Equatable, Sendable {
  case actionable(String)
  case unexpected

  /// The remedy of an actionable failure; nil for an unexpected one.
  public var recovery: String? {
    if case .actionable(let recovery) = self { return recovery }
    return nil
  }
}

/// The desktop's `classifyError` and the remedies that go with it (`additionalRecovery`, `namedSystemCause`), ported
/// for a daemon failure: what a code's record says of it (`DaemonCodeRecord.recovery`, `causeOnly`,
/// `acknowledgedNotice`), the cause the system's text names (`SystemFailureCause(daemon:)`), and the special cases the
/// desktop decides in code. `record` gives a code's record, `os` is the daemon host's operating system as a variant rule
/// names it, and `has` says whether the shared table holds a key.
public struct ErrorClassifier {
  public var record: (String) -> DaemonCodeRecord?
  public var os: String
  public var has: (String) -> Bool

  public init(
    record: @escaping (String) -> DaemonCodeRecord?, os: String = DaemonWording.defaultOS,
    has: @escaping (String) -> Bool
  ) {
    self.record = record
    self.os = os
    self.has = has
  }

  /// The remedy that has nothing left to retry, for the codes the desktop names (`withoutRetry`).
  private static let withoutRetry: [String: String] = [
    "installGit": "installGitNoRetry", "appDataAccess": "appDataAccessNoRetry",
    "appDataDiskSpace": "appDataDiskSpaceNoRetry", "appDataOther": "appDataOtherNoRetry",
    "diskSpace": "diskSpaceNoRetry", "access": "accessNoRetry",
  ]

  /// The remedies of a nested failure that name a session to unlock, wait for or archive, worded for a handoff that
  /// failed after the work moved (`HANDOFF_ORIGINAL_RECOVERY`).
  private static let handoffOriginal: [String: String] = [
    "unlock": "unlockOriginal", "wait": "waitOriginal", "stopSessions": "stopSessionsNoRetry",
  ]

  /// A conversation move's remedy by its `cause` (`RELOCATION_CAUSE_RECOVERY`); a cause this build does not know, and
  /// none, is `other`, which names none.
  private static let relocationRecovery: [String: String] = [
    "permission_denied": "access", "busy": "fileBusy", "no_space": "diskSpace", "symlink": "symlink",
    "not_restored": "notRestored",
  ]

  /// A `source_unavailable`'s remedy by its `cause` (`SOURCE_CAUSE_RECOVERY`, `sourceUnavailableCause`): none is
  /// `missing`, one this build does not know `other`.
  private static let sourceRecovery: [String: String] = [
    "missing": "sourceGone", "link": "sourceLink", "not_a_directory": "sourceNotFolder", "other": "sourceUnreadable",
  ]

  /// A `store_write_failed`'s remedy by its `cause` (`STORE_WRITE_CAUSE_RECOVERY`): one this build does not know, and
  /// none, are `other`.
  private static let storeWriteCauseRecovery: [String: String] = [
    "access": "appDataAccess", "disk_full": "appDataDiskSpace", "other": "appDataOther",
  ]

  /// A `path_link_refused`'s remedy by its `cause` (`PATH_LINK_REFUSED_RECOVERY`): any cause but these has none.
  private static let pathLinkRefusedRecovery: [String: String] = [
    "ambiguous": "pathLinkAmbiguous", "launchable": "pathLinkLaunchable", "not_private": "pathLinkNotPrivate",
  ]

  /// The variants of `binary_not_found` on a launch's fallback environment (`SHELL_FALLBACK_VARIANTS`).
  private static let shellFallbackVariants: Set<String> = [
    "binary_not_found.fallback", "binary_not_found.earlier_capture", "binary_not_found.daemon",
  ]

  /// How the desktop's alert treats `error` (`classifyError`), `explicit` being a remedy the surface that shows it names
  /// for it (the desktop's call-site `recovery`).
  public func classify(_ error: DaemonError, recovery explicit: String? = nil) -> ErrorClassification {
    // The work has moved and the receiving session is running, so nothing is left to retry: the remedy of the failure
    // it carries, without a step that retries, ahead of every other. A failure it names no code for stays unexpected.
    if Self.isHandoffAfterMove(error) {
      guard let nested = Self.nestedFailure(of: error) else { return .unexpected }
      guard case .actionable(let recovery) = classify(nested) else { return .unexpected }
      let without = Self.withoutRetry[recovery] ?? recovery
      return .actionable(Self.handoffOriginal[without] ?? without)
    }
    // Ahead of an explicit remedy and of the system's text: the cause names the application's own data.
    if let stored = storeWriteRecovery(error) { return .actionable(stored) }
    if explicit == nil, error.code == "message_not_sent", error.params["submit_retry"] == "once" {
      return .actionable("submitRetry")
    }
    // A remedy of the surface that the system's text cannot override (reading a file, the application's own data).
    if let explicit,
      ["issueAddress", "openExternal", "fileRead", "appDataAccess", "appDataDiskSpace", "appDataOther"].contains(
        explicit)
    {
      return .actionable(explicit)
    }
    if Self.isNotRestored(error) { return .actionable("notRestored") }
    // A denied read keeps its own remedy over the access remedy the system's text names, which is about writing.
    if explicit == nil, record(error.code)?.recovery == "readAccess" { return .actionable("readAccess") }
    // A failed automatic switch has nothing left to retry, and its nested cause's domain remedy is not for the person
    // to act on: only an older item kept aside and what the system said (a full disk, a denied access) are.
    if error.code == "account_switch_automatically_failed" {
      guard let nested = Self.nestedFailure(of: error) else { return .unexpected }
      if DaemonWording.isUncatalogued(nested, record: record(nested.code), os: os, has: has) {
        guard case .actionable(let recovery) = classify(nested) else { return .unexpected }
        return .actionable(Self.withoutRetry[recovery] ?? recovery)
      }
      if Self.isNotRestored(nested) { return .actionable("notRestoredAutomatic") }
      if let stored = storeWriteRecovery(nested) { return .actionable(Self.withoutRetry[stored] ?? stored) }
      return .actionable(Self.environmentRecovery(nested).map { Self.withoutRetry[$0] ?? $0 } ?? "none")
    }
    // Ahead of the system's text, whose remedy would otherwise be added.
    if explicit == nil, record(error.code)?.causeOnly == true { return .actionable("none") }
    if let remedy = Self.environmentRecovery(error) ?? explicit { return .actionable(remedy) }
    let code = remedyCode(error)
    if code == "source_unavailable" {
      let cause = error.params["cause"]
      return .actionable(cause.map { Self.sourceRecovery[$0] ?? "sourceUnreadable" } ?? "sourceGone")
    }
    if code == "path_link_refused" {
      return .actionable(error.params["cause"].flatMap { Self.pathLinkRefusedRecovery[$0] } ?? "none")
    }
    if Self.onlyKeptForTheirFolder(error) { return .actionable("none") }
    // Remedied as it is worded: the variant its record names for a missing `git`, or for a CLI not found on a launch's
    // fallback environment.
    let worded = code.map { messageCode($0, params: Self.nestedFailureParams(code: $0, error.params)) }
    if worded == "binary_not_found.git" { return .actionable("installGit") }
    if let worded, Self.shellFallbackVariants.contains(worded) { return .actionable("shellFallback") }
    if code == "session_did_not_stop", error.params["cause"] == "open_in_app" { return .actionable("stopProcessWait") }
    if isProjectBranchesWithoutGit(error) { return .actionable("installGitNoRetry") }
    if let code, let domain = record(code)?.recovery { return .actionable(domain) }
    // A notice to acknowledge is no failure: with no remedy of its own, its sentence is all there is to it.
    if let code, record(code)?.acknowledgedNotice == true { return .actionable("none") }
    if code == "relocation_failed", let relocation = error.params["cause"].flatMap({ Self.relocationRecovery[$0] }) {
      return .actionable(relocation)
    }
    return .unexpected
  }

  /// The remedy said after a failure's own (`additionalRecovery`): what a failure that kept an older item aside asks
  /// for from the system's text; what a handoff that failed after the work moved left behind; and what a removal that
  /// could not tell what went along with its folder for want of Git left to look at.
  public func additionalRecovery(_ error: DaemonError) -> String? {
    if isProjectBranchesWithoutGit(error) { return "projectBranches" }
    if error.code == "handoff_archive_failed" { return "archiveOriginal" }
    if error.code == "handoff_move_failed" { return "handoffBothRunning" }
    if Self.isNotRestored(error) { return Self.environmentRecovery(error) }
    guard error.code == "account_switch_automatically_failed", let cause = Self.nestedFailure(of: error),
      Self.isNotRestored(cause)
    else { return nil }
    return Self.environmentRecovery(cause).map { Self.withoutRetry[$0] ?? $0 }
  }

  /// The cause the system's text names in a failure that states only its cause (`namedSystemCause`), which its alert
  /// says after the failure's own sentence; nil for any other failure, and where the text names none.
  public func namedSystemCause(_ error: DaemonError) -> SystemFailureCause? {
    guard record(error.code)?.causeOnly == true else { return nil }
    let cause = SystemFailureCause(daemon: error)
    return cause == .other ? nil : cause
  }

  /// The remedy the system's text names (`environmentRecovery`): a full disk or a denied access.
  private static func environmentRecovery(_ error: DaemonError) -> String? {
    switch SystemFailureCause(daemon: error) {
    case .diskSpace: "diskSpace"
    case .access: "access"
    case .other: nil
    }
  }

  /// A handoff that failed once the receiving session was running and the work had moved.
  private static func isHandoffAfterMove(_ error: DaemonError) -> Bool {
    error.code == "handoff_archive_failed" || error.code == "handoff_move_failed"
  }

  /// A move whose older item could not be put back.
  private static func isNotRestored(_ error: DaemonError) -> Bool {
    error.code == "relocation_failed" && error.params["cause"] == "not_restored"
  }

  /// The failure a nesting code's `reason_code` names, as a failure of its own (its `reason` as the message); nil where
  /// it names none or itself.
  private static func nestedFailure(of error: DaemonError) -> DaemonError? {
    guard let cause = error.params["reason_code"], !cause.isEmpty, cause != error.code else { return nil }
    return DaemonError(
      code: cause, params: nestedFailureParams(code: cause, error.params), message: error.params["reason"] ?? "")
  }

  /// The params of the failure `code` another message nests, as it carries them itself (`nestedFailureParams`).
  private static func nestedFailureParams(code: String, _ params: [String: String]) -> [String: String] {
    guard params["reason_code"] == code, let inner = params["inner_reason_code"] else { return params }
    var nested = params
    nested["reason"] = params["inner_reason"] ?? ""
    nested["reason_code"] = inner
    return nested
  }

  /// The code whose remedy `error` shows: the failure a `failureAndRemedy` code nests, or its own.
  private func remedyCode(_ error: DaemonError) -> String? {
    record(error.code)?.failureAndRemedy == true ? error.params["reason_code"] : error.code
  }

  /// The code a failure of `code` is worded under (`messageCode`): `<code>.<variant>` where its rule chooses one.
  private func messageCode(_ code: String, params: [String: String]) -> String {
    record(code)?.variant?.variant(for: params, os: os).map { "\(code).\($0)" } ?? code
  }

  /// The remedy of a failed read or write of the application's own database by the daemon's `cause`, raised directly
  /// or nested in a failure whose remedy is its cause's.
  private func storeWriteRecovery(_ error: DaemonError) -> String? {
    guard remedyCode(error) == "store_write_failed" else { return nil }
    return error.params["cause"].flatMap { Self.storeWriteCauseRecovery[$0] } ?? "appDataOther"
  }

  /// A project's removal that could not tell what went along with its folder because the user's `git` was not found.
  private func isProjectBranchesWithoutGit(_ error: DaemonError) -> Bool {
    error.code == "project_branches_not_determined"
      && messageCode(error.code, params: error.params) == "project_branches_not_determined.git"
  }

  /// Whether every item a `session_branches_not_removed` names is a worktree kept for what its folder is or may hold
  /// (the desktop's `onlyKeptForTheirFolder`, `isKeptForItsFolder`), so the alert adds no remedy of its own.
  private static func onlyKeptForTheirFolder(_ error: DaemonError) -> Bool {
    guard error.code == "session_branches_not_removed", let data = error.params["items"]?.data(using: .utf8),
      let items = try? JSONSerialization.jsonObject(with: data) as? [Any], !items.isEmpty
    else { return false }
    return items.allSatisfy { item in
      guard let item = item as? [String: Any], item["state"] as? String == "failed" else { return false }
      let cause = item["cause"] as? String
      return cause == "project_folder_unknown" || cause == "protected_folder"
    }
  }
}
