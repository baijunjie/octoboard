import Foundation
import OctoboardClient
import Testing

@testable import OctoboardFeatures

/// The desktop's classification cases (`packages/ui/src/errors/errorRecovery.test.ts`) for the app's port, read with
/// the generated code records and the shared table, and the guidance the alert gives for each kind.
@Suite struct ErrorClassificationTests {
  private let english = Localizer(daemonLanguage: "en")

  private func classify(_ code: String, _ params: [String: String] = [:], message: String = "localized text")
    -> ErrorClassification
  {
    english.classification(DaemonError(code: code, params: params, message: message))
  }

  @Test(arguments: [
    ("path_not_found", "path"), ("source_unavailable", "sourceGone"), ("path_already_exists", "pathExists"),
    ("session_locked", "unlock"), ("account_name_taken", "uniqueName"), ("invalid_launch_setting", "launchSetting"),
    ("model_change_did_not_come_up", "modelChange"), ("switch_did_not_come_up", "switchRelaunch"),
    ("model_change_did_not_stop", "stopProcess"), ("connection_closed", "connection"),
    ("not_a_git_repository", "repository"), ("conversation_unresumable", "unresumable"),
    ("provider.codex.unarchive_failed", "provider.codex.unarchive_failed.remedy"),
    ("provider.codex.native_program_missing", "none"), ("session_branches_not_removed", "sessionBranches"),
    ("project_branches_not_determined", "projectBranches"), ("session_working", "wait"), ("session_busy", "wait"),
    ("session_changing", "wait"), ("session_owner_changing", "ownerChanging"),
    ("session_binding_changed", "ownerMoved"),
    ("session_not_bound", "session"), ("quick_create_owner_gone", "ownerGone"), ("icon_not_an_image", "avatarImage"),
    ("icon_too_large", "avatarSize"), ("console_session_never_bound", "none"), ("session_not_bound_to_owner", "none"),
    ("handoff_messages_dropped", "lostMessages"), ("sharing_messages_dropped", "sharingLostMessages"),
    ("message_not_sent", "unsentMessage"), ("process_shares_agent_console", "none"),
    ("process_in_agent_command_group", "none"), ("agent_not_installed", "tool"),
    ("agent_cli_update_unsupported", "none"), ("agent_cli_update_running", "none"),
    ("agent_availability_pending", "availability"), ("added_agents_undecided", "availability"),
    ("account_order_invalid", "refresh"), ("unknown_shell_terminal", "refresh"),
    ("queued_messages_lost", "refreshMessages"), ("queued_message_not_found", "refresh"),
    ("queued_message_sending", "none"), ("queued_message_discarded", "none"),
    ("queued_messages_dropped", "refreshMessages"), ("agent_already_added", "addedAgents"),
    ("agent_order_invalid", "addedAgents"), ("agent_not_added", "agentNotAdded"),
    ("provider.grok.sandbox_unsupported", "provider.grok.sandbox_unsupported.remedy"),
    ("export_empty", "exportSelection"), ("import_accounts_missing", "configuration"),
    ("import_connectors_missing", "configuration"), ("import_agent_missing", "configuration"),
    ("import_resolution_invalid", "configuration"), ("import_settings_missing", "configuration"),
    ("default_account_not_shareable", "accountNotShareable"), ("account_sharing_failed", "accountSharing"),
    ("account_still_sharing", "accountBusy"), ("account_in_use", "accountBusy"),
    ("sharing_session_did_not_stop", "sharingStop"), ("account_sharing_in_progress", "accountChanging"),
    ("account_disabled", "accountDisabled"), ("account_not_signed_in", "accountNotSignedIn"),
    ("daemon_shutting_down", "none"), ("holders_in_service", "none"), ("agent_update_running", "none"),
    ("git_failed", "gitFailure"), ("git_clone_failed", "gitFailure"), ("git_push_failed", "gitFailure"),
    ("git_pull_failed", "gitFailure"), ("no_upstream_to_pull", "noUpstream"), ("pull_merge_conflict", "mergeConflict"),
    ("git_switch_failed", "gitSwitchFailure"), ("git_restore_failed", "gitRestoreFailure"),
    ("git_operation_in_progress", "none"), ("push_in_progress", "none"), ("terminal_unavailable", "openTerminal"),
    ("directory_unavailable", "openFileManager"), ("path_open_failed", "openDefaultApplication"),
    ("sharing_resume_failed", "none"), ("message_acceptance_unconfirmed", "none"), ("message_refused", "none"),
    ("terminal_input_lost", "none"), ("trust_not_carried_over", "none"), ("account_sharing_repair_failed", "none"),
    ("provider.codex.relocation_config_unreadable", "provider.codex.relocation_config_unreadable.remedy"),
    ("provider.codex.relocation_home_unlocatable", "provider.codex.relocation_home_unlocatable.remedy"),
    ("provider.codex.login_busy", "none"), ("provider_unsupported", "none"), ("login_already_running", "none"),
    ("login_not_running", "none"), ("login_question_not_open", "none"), ("reset_credit_in_progress", "none"),
    ("reset_credit_timed_out", "none"), ("reset_credit_failed", "resetCredit"),
    ("reset_credit_not_signed_in", "resetCreditLogin"),
  ])
  func classifiesAKnownCodeWithItsRemedy(code: String, recovery: String) {
    #expect(classify(code, ["session": "s1"]) == .actionable(recovery))
  }

  @Test func classifiesAMissingGitAsItsOwnRemedyAndAnyOtherMissingBinaryAsTheGenericOne() {
    #expect(classify("binary_not_found", ["binary": "git"]) == .actionable("installGit"))
    #expect(classify("binary_not_found", ["binary": "claude"]) == .actionable("tool"))
  }

  @Test func remediesACLINotFoundOnALaunchsFallbackEnvironment() {
    let snapshot = [
      "reason": "the shell took too long", "reason_code": "shell_environment_timeout", "shell": "/bin/zsh",
      "command": "env", "timeout": "10s",
    ]
    for cause in ["earlier_capture", "daemon", "newer"] {
      let params = snapshot.merging(["binary": "codex", "cause": cause]) { $1 }
      #expect(classify("binary_not_found", params) == .actionable("shellFallback"))
    }
    let launch = [
      "title": "Hub", "reason": "not found", "reason_code": "binary_not_found", "binary": "codex", "cause": "daemon",
      "inner_reason": "the shell took too long", "inner_reason_code": "shell_environment_timeout", "shell": "/bin/zsh",
      "command": "env", "timeout": "10s",
    ]
    #expect(classify("launch_failed", launch) == .actionable("shellFallback"))
    let plain = ["title": "Hub", "reason": "not found", "reason_code": "binary_not_found", "binary": "codex"]
    #expect(classify("launch_failed", plain) == .actionable("tool"))
  }

  @Test func remediesARemovalThatCouldNotTellItsLeftoversForWantOfGit() {
    let params = ["name": "Docs", "detail": "raw", "reason": "raw", "reason_code": "binary_not_found", "binary": "git"]
    let noGit = DaemonError(code: "project_branches_not_determined", params: params, message: "raw")
    #expect(english.classification(noGit) == .actionable("installGitNoRetry"))
    #expect(english.classifier.additionalRecovery(noGit) == "projectBranches")
    var other = params
    other["reason_code"] = "internal_error"
    let otherError = DaemonError(code: "project_branches_not_determined", params: other, message: "raw")
    #expect(english.classification(otherError) == .actionable("projectBranches"))
    #expect(english.classifier.additionalRecovery(otherError) == nil)
  }

  @Test func givesALeftoverListOfWorktreesKeptForTheirFolderNoRemedy() throws {
    func left(_ items: [[String: Any]]) throws -> ErrorClassification {
      let json = String(decoding: try JSONSerialization.data(withJSONObject: items), as: UTF8.self)
      return classify("session_branches_not_removed", ["count": String(items.count), "items": json], message: "text")
    }
    let untold: [String: Any] = [
      "kind": "worktree", "name": "/wt", "branch": "a", "state": "failed", "uncommitted": false,
      "detail": "could not be told", "cause": "project_folder_unknown",
    ]
    var protected = untold
    protected["cause"] = "protected_folder"
    let failed: [String: Any] = [
      "kind": "branch", "name": "fix/a", "branch": "fix/a", "state": "failed", "uncommitted": false,
      "detail": "error: refused", "cause": NSNull(),
    ]
    #expect(try left([untold, untold]) == .actionable("none"))
    #expect(try left([untold, protected]) == .actionable("none"))
    #expect(try left([untold, failed]) == .actionable("sessionBranches"))
    #expect(try left([failed]) == .actionable("sessionBranches"))
  }

  @Test(
    arguments: [
      ("missing", "sourceGone"), ("link", "sourceLink"), ("not_a_directory", "sourceNotFolder"),
      ("other", "sourceUnreadable"), ("a_future_cause", "sourceUnreadable"), (nil, "sourceGone"),
    ] as [(String?, String)])
  func givesASourceUnavailableTheRemedyOfItsCause(cause: String?, recovery: String) {
    var params = ["path": "/p", "detail": "x"]
    params["cause"] = cause
    #expect(classify("source_unavailable", params) == .actionable(recovery))
  }

  @Test(
    arguments: [
      ("access", "appDataAccess"), ("disk_full", "appDataDiskSpace"), ("other", "appDataOther"),
      ("a_future_cause", "appDataOther"), (nil, "appDataOther"),
    ] as [(String?, String)])
  func givesAStoreWriteFailedTheRemedyForTheApplicationsData(cause: String?, recovery: String) {
    var params = ["detail": "attempt to write a readonly database: Error code 1544"]
    params["cause"] = cause
    #expect(classify("store_write_failed", params) == .actionable(recovery))
  }

  @Test func keepsTheCauseOfAStoreWriteFailedOverASignatureInItsDetail() {
    let full = ["cause": "disk_full", "detail": "Permission denied (os error 13)"]
    #expect(classify("store_write_failed", full) == .actionable("appDataDiskSpace"))
    let denied = DaemonError(
      code: "store_write_failed", params: ["cause": "access", "detail": "No space left on device (os error 28)"],
      message: "text")
    #expect(english.classification(denied) == .actionable("appDataAccess"))
    #expect(english.classifier.classify(denied, recovery: "diskSpace") == .actionable("appDataAccess"))
  }

  @Test func givesAStoreWriteFailedNestedInALaunchOrASwitchTheRemedyOfItsCause() {
    let detail = "database or disk is full: Error code 13: Insertion failed because database is full"
    let nested = ["reason": detail, "reason_code": "store_write_failed", "detail": detail]
    #expect(classify("launch_failed", nested.merging(["cause": "disk_full"]) { $1 }) == .actionable("appDataDiskSpace"))
    let switched = { (cause: String) in
      classify(
        "account_switch_automatically_failed",
        nested.merging(["agent": "Claude Code", "from": "A", "account": "B", "cause": cause]) { $1 })
    }
    #expect(switched("disk_full") == .actionable("appDataDiskSpaceNoRetry"))
    #expect(switched("access") == .actionable("appDataAccessNoRetry"))
    #expect(switched("other") == .actionable("appDataOtherNoRetry"))
    let handoff = nested.merging(["receiving_session": "s2", "cause": "other"]) { $1 }
    #expect(classify("handoff_archive_failed", handoff) == .actionable("appDataOtherNoRetry"))
    #expect(
      classify("handoff_move_failed", handoff.merging(["cause": "disk_full"]) { $1 })
        == .actionable("appDataDiskSpaceNoRetry"))
  }

  @Test func givesAHandoffThatFailedAfterTheWorkMovedTheRemedyOfItsCauseWithoutARetry() {
    let params = ["receiving_session": "s2", "session": "s1"]
    let locked = { (code: String) in
      DaemonError(
        code: code, params: params.merging(["reason": "locked", "reason_code": "session_locked"]) { $1 }, message: "")
    }
    #expect(english.classification(locked("handoff_move_failed")) == .actionable("unlockOriginal"))
    let busy = params.merging(["reason": "busy", "reason_code": "session_lock_busy"]) { $1 }
    #expect(classify("handoff_archive_failed", busy) == .actionable("waitOriginal"))
    let running = params.merging(["reason": "running", "reason_code": "session_has_running_sessions"]) { $1 }
    #expect(classify("handoff_move_failed", running) == .actionable("stopSessionsNoRetry"))
    let denied = params.merging([
      "reason": "denied (os error 13)", "reason_code": "internal_error", "detail": "denied (os error 13)",
    ]) { $1 }
    #expect(classify("handoff_move_failed", denied) == .actionable("accessNoRetry"))
    #expect(classify("handoff_move_failed", ["receiving_session": "s2"]) == .unexpected)
    #expect(english.classifier.additionalRecovery(locked("handoff_archive_failed")) == "archiveOriginal")
    #expect(english.classifier.additionalRecovery(locked("handoff_move_failed")) == "handoffBothRunning")
  }

  @Test func keepsInternalProtocolAndUnknownFailuresUnexpectedUnlessTheSystemsTextNamesACause() {
    for code in ["internal_error", "unreadable_request", "field_required", "conflicting_fields", "a_future_code"] {
      #expect(classify(code, message: "failure") == .unexpected, "\(code)")
    }
    #expect(classify("internal_error", message: "Missing asset (os error 2)") == .unexpected)
    #expect(classify("internal_error", message: "No space left on device (os error 28)") == .actionable("diskSpace"))
    #expect(classify("internal_error", ["detail": "Permission denied (os error 13)"]) == .actionable("access"))
  }

  @Test func givesADeniedReadItsOwnRemedyOverTheWritingOne() {
    let error = DaemonError(
      code: "permission_denied", params: ["path": "/p", "detail": "Permission denied (os error 13)"], message: "denied")
    #expect(english.classification(error) == .actionable("readAccess"))
    #expect(english.classifier.classify(error, recovery: "fileRead") == .actionable("fileRead"))
  }

  @Test(
    arguments: [
      ("permission_denied", ErrorClassification.actionable("access")), ("busy", .actionable("fileBusy")),
      ("other", .unexpected), ("a_future_cause", .unexpected), ("constructor", .unexpected), (nil, .unexpected),
    ] as [(String?, ErrorClassification)])
  func wordsAConversationMoveByItsCause(cause: String?, expected: ErrorClassification) {
    var params = ["path": "/p", "stage": "copy", "detail": "x"]
    params["cause"] = cause
    #expect(classify("relocation_failed", params) == expected)
  }

  @Test(
    arguments: [
      ("ambiguous", "pathLinkAmbiguous"), ("launchable", "pathLinkLaunchable"), ("not_private", "pathLinkNotPrivate"),
      ("not_a_file_or_folder", "none"), ("unreadable", "none"), ("unanswered", "none"), ("other", "none"),
      ("a_future_cause", "none"), ("constructor", "none"), (nil, "none"),
    ] as [(String?, String)])
  func givesARefusedPathLinkTheRemedyOfItsCause(cause: String?, recovery: String) {
    var params = ["path": "a.ts"]
    params["cause"] = cause
    #expect(classify("path_link_refused", params) == .actionable(recovery))
  }

  @Test(arguments: [
    ("No space left on device (os error 28)", "diskSpaceNoRetry"), ("Permission denied (os error 13)", "accessNoRetry"),
  ])
  func givesAFailedAutomaticSwitchARemedyWithoutTheOperationToRetry(detail: String, recovery: String) {
    let params = [
      "agent": "Claude Code", "from": "A", "account": "B", "reason": detail, "reason_code": "internal_error",
      "detail": detail,
    ]
    #expect(classify("account_switch_automatically_failed", params) == .actionable(recovery))
  }

  @Test func givesRemovingAnAccountWithItsDirectoryNoRemedyEvenWhereTheSystemsTextNamesOne() {
    for code in [
      "account_directory_trash_failed", "account_directory_shared", "account_directory_protected",
      "account_has_running_sessions", "account_being_removed",
    ] {
      #expect(classify(code, ["detail": "Permission denied (os error 13)"], message: "x") == .actionable("none"))
    }
  }

  @Test(arguments: [
    (["cause": "open_in_app"], "stopProcessWait"), ([:], "stopProcess"),
    (["cause": "from_a_newer_daemon"], "stopProcess"),
  ])
  func classifiesASessionThatDidNotStop(params: [String: String], recovery: String) {
    #expect(classify("session_did_not_stop", params.merging(["session": "s1"]) { $1 }) == .actionable(recovery))
  }

  @Test func classifiesAMessageNotSentForASingleRetryByThatRetry() {
    #expect(classify("message_not_sent", ["submit_retry": "once"]) == .actionable("submitRetry"))
  }

  // MARK: The guidance

  @Test func everyRemedyACodeGivesHasWordsWithEveryPlaceholderFilled() {
    let error = DaemonError(code: "", message: "")
    for (code, record) in Localizer.daemonCodes {
      guard let recovery = record.recovery, recovery != "none" else { continue }
      let text = english.recoveryText(recovery, error: DaemonError(code: code, message: ""))
      #expect(text != nil, "\(code): \(recovery)")
      #expect(text?.contains("{") == false, "\(code): \(text ?? "")")
    }
    // The remedies the classification names beyond the codes' own.
    for recovery in [
      "diskSpace", "access", "diskSpaceNoRetry", "accessNoRetry", "notRestored", "notRestoredAutomatic", "submitRetry",
      "sourceLink", "sourceNotFolder", "sourceUnreadable", "pathLinkAmbiguous", "pathLinkLaunchable",
      "pathLinkNotPrivate", "installGit", "installGitNoRetry", "shellFallback", "stopProcessWait", "fileBusy",
      "symlink",
      "appDataAccess", "appDataDiskSpace", "appDataAccessNoRetry", "appDataDiskSpaceNoRetry", "appDataOtherNoRetry",
      "unlockOriginal", "waitOriginal", "stopSessionsNoRetry", "archiveOriginal", "handoffBothRunning",
    ] {
      let text = english.recoveryText(recovery, error: error)
      #expect(text != nil, "\(recovery)")
      #expect(text?.contains("{") == false, "\(recovery): \(text ?? "")")
    }
    #expect(english.recoveryText("none", error: error) == nil)
  }

  @Test func theAlertSaysTheRemedyOfAnActionableFailureUnlessItsSentenceCarriesIt() {
    let locked = DaemonError(code: "session_locked", params: ["session": "s1"], message: "x")
    // `session_locked` has a remedy line of its own, which its sentence already says.
    #expect(english.guidance(locked, issueURL: "").isEmpty)
    let added = DaemonError(code: "agent_order_invalid", message: "x")
    #expect(english.guidance(added, issueURL: "") == [english.recoveryText("addedAgents", error: added)!])
    // A cause only, and a notice to acknowledge, add none.
    #expect(
      english.guidance(DaemonError(code: "account_being_removed", params: ["name": "W"], message: "x"), issueURL: "")
        .isEmpty)
    // An unexpected failure asks to be reported instead.
    let issueURL = "https://example.com/issues/new"
    #expect(
      english.guidance(DaemonError(code: "unreadable_request", message: "x"), issueURL: issueURL)
        == [english.reportGuidance(issueURL: issueURL)!])
  }

  @Test func aSignInHintStandsInForTheAdviceToLogIn() {
    let error = DaemonError(code: "account_not_signed_in", params: ["account": "Work"], message: "x")
    #expect(english.guidance(error, issueURL: "") == [english.recoveryText("accountNotSignedIn", error: error)!])
    #expect(english.guidance(error, issueURL: "", signInHint: "Run tool login.") == ["Run tool login."])
  }

  @Test func aFailureThatStatesOnlyItsCauseNamesTheCauseTheSystemsTextGives() {
    let error = DaemonError(
      code: "account_being_removed", params: ["name": "W", "detail": "Permission denied (os error 13)"], message: "x")
    #expect(
      english.alertText(error, issueURL: "").hasPrefix(
        english.message(error) + english.shared("common.sentenceSeparator") + "Access was denied."))
    let plain = DaemonError(code: "account_being_removed", params: ["name": "W"], message: "x")
    #expect(english.alertText(plain, issueURL: "") == english.message(plain))
  }

  @Test func aHandoffThatFailedAfterTheWorkMovedSaysWhatItLeftBehind() {
    let error = DaemonError(
      code: "handoff_archive_failed",
      params: ["receiving_session": "s2", "reason": "locked", "reason_code": "session_locked"],
      message: "x")
    let lines = english.guidance(error, issueURL: "")
    #expect(lines.last == english.recoveryText("archiveOriginal", error: error))
  }

  @Test func anUncataloguedFailureTheUserCanActOnSaysTheOperationDidNotComplete() {
    #expect(
      english.uncataloguedSummaryKey(DaemonError(code: "a_future_code", message: "x")) == "error.unexpected.summary")
    #expect(
      english.uncataloguedSummaryKey(DaemonError(code: "a_future_code", params: ["errno": "28"], message: "x"))
        == "error.systemFailure.diskSpace")
    #expect(english.hasShared("error.systemFailure.other"))
  }

  @Test func theIssueReportQuotesTheRawTextAnAlertShows() {
    let detailed = DaemonError(code: "permission_denied", params: ["path": "/p", "detail": "EACCES"], message: "x")
    #expect(english.rawFailureText(detailed) == "EACCES")
    #expect(english.rawFailureText(DaemonError(code: "a_future_code", message: "Newer words.")) == "Newer words.")
    #expect(english.rawFailureText(DaemonError(code: "session_locked", message: "Locked.")) == nil)
    #expect(Localizer.languageTag("zh-Hans") == "zh-CN")
    #expect(Localizer.languageTag("ja") == "ja")
  }

  private var classifier: ErrorClassifier { english.classifier }

  @Test(arguments: [
    ("Permission denied (os error 13)", "appDataAccess"), ("No space left on device (os error 28)", "appDataDiskSpace"),
  ])
  func aFailedWriteToTheAppsOwnDataNamesNoFolderToChoose(detail: String, recovery: String) {
    let error = DaemonError(code: "internal_error", params: ["detail": detail], message: detail)
    #expect(classifier.appDataRecovery(error) == recovery)
    #expect(english.classification(error, recovery: classifier.appDataRecovery(error)) == .actionable(recovery))
  }

  @Test func anExplicitRemedyForTheAppsOwnDataWinsOverTheSystemsText() {
    let denied = DaemonError(
      code: "internal_error", params: ["detail": "Permission denied (os error 13)"], message: "x")
    #expect(english.classification(denied, recovery: "appDataDiskSpace") == .actionable("appDataDiskSpace"))
  }

  @Test func aFailureWithoutAnAccessOrDiskSpaceTextKeepsItsOwnRemedy() {
    let unoffered = DaemonError(
      code: "invalid_launch_setting", params: ["field": "model", "value": "x", "agent": "Codex"], message: "no")
    #expect(classifier.appDataRecovery(unoffered) == nil)
    #expect(
      english.classification(unoffered, recovery: classifier.appDataRecovery(unoffered))
        == classify(
          "invalid_launch_setting", ["field": "model", "value": "x", "agent": "Codex"]))
  }

  @Test func aDeniedAccessWhereAFolderIsChosenKeepsTheFolderRemedy() {
    #expect(classify("internal_error", ["detail": "Permission denied (os error 13)"]) == .actionable("access"))
    #expect(classify("relocation_failed", ["cause": "permission_denied"]) == .actionable("access"))
  }

  @Test func changeModelTakesBackALaunchSettingTheAgentDoesNotOffer() {
    let params = ["field": "model", "value": "x", "agent": "Codex"]
    let unoffered = DaemonError(code: "invalid_launch_setting", params: params, message: "no")
    #expect(classifier.modelChangeRecovery(unoffered) == "changeModelSetting")
    #expect(english.classification(unoffered, recovery: "changeModelSetting") == .actionable("changeModelSetting"))
    #expect(classify("invalid_launch_setting", params) == .actionable("launchSetting"))
    #expect(classifier.modelChangeRecovery(DaemonError(code: "model_change_did_not_stop", message: "x")) == nil)
  }

  @Test func aMissingPathAndTheSystemsCauseStandOverTheAppThatFailedToOpen() {
    let gone = DaemonError(code: "path_open_failed", message: "gone")
    #expect(english.classification(gone, recovery: "hostPathGone") == .actionable("hostPathGone"))
    #expect(classify("directory_unavailable", ["detail": "Permission denied (os error 13)"]) == .actionable("access"))
    // A path a host no longer has, from a code whose record says so.
    #expect(
      classifier.hostPathRecovery(DaemonError(code: "path_not_found", params: ["path": "/p"], message: "x"))
        == "hostPathGone")
    #expect(
      classifier.hostPathRecovery(DaemonError(code: "outside_scope", params: ["path": "/p"], message: "x")) == nil)
  }

  @Test func theSystemsCauseIsSaidAfterACauseOnlySentence() {
    let denied = DaemonError(
      code: "account_directory_protected", params: ["detail": "Permission denied (os error 13)"], message: "x")
    #expect(english.withSystemCause("Kept.", of: denied).hasPrefix("Kept."))
    #expect(english.withSystemCause("Kept.", of: denied) != "Kept.")
    let plain = DaemonError(code: "account_directory_protected", message: "x")
    #expect(english.withSystemCause("Kept.", of: plain) == "Kept.")
  }
}
