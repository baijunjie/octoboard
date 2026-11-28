import Foundation
import Testing

@testable import OctoboardClient

/// A rule as the generator writes it into `DaemonCodes.json`.
private func rule(_ json: String) throws -> DaemonVariantRule {
  try JSONDecoder().decode(DaemonVariantRule.self, from: Data(json.utf8))
}

@Suite struct DaemonWordingTests {
  private let field = """
    {"literals": ["description", "name"], "tree": {"param": "field",
      "branches": {"=description": {"variant": "description"}, "=name": {"variant": "name"}},
      "else": {"variant": null}}}
    """

  @Test func aRuleChoosesTheVariantByTheParamsLiteral() throws {
    let rule = try rule(field)
    #expect(rule.variant(for: ["field": "name"], os: "macos") == "name")
    #expect(rule.variant(for: ["field": "description"], os: "macos") == "description")
    #expect(rule.variant(for: ["field": "title"], os: "macos") == nil)
    #expect(rule.variant(for: [:], os: "macos") == nil)
  }

  @Test func aRuleChoosesByNumberAndByHost() throws {
    let resets = try rule(
      """
      {"literals": [], "tree": {"param": "resets_at",
        "branches": {"zero": {"variant": "resets"}, "number": {"variant": "resets"}}, "else": {"variant": null}}}
      """)
    #expect(resets.variant(for: ["resets_at": "1700000000"], os: "macos") == "resets")
    #expect(resets.variant(for: ["resets_at": "0"], os: "macos") == "resets")
    #expect(resets.variant(for: ["resets_at": "soon"], os: "macos") == nil)
    let host = try rule(
      """
      {"literals": [], "tree": {"param": "$os", "branches": {"macos": {"variant": null}},
        "else": {"variant": "accountPermissions"}}}
      """)
    #expect(host.variant(for: [:], os: "macos") == nil)
    #expect(host.variant(for: [:], os: "linux") == "accountPermissions")
  }

  @Test func aValueIsClassedAsTheGeneratorClassedIt() throws {
    let rule = try rule(field)
    #expect(rule.classify(nil) == "absent")
    #expect(rule.classify("") == "empty")
    #expect(rule.classify("name") == "=name")
    #expect(rule.classify("000") == "zero")
    #expect(rule.classify("42") == "number")
    #expect(rule.classify("042") == "padded")
    #expect(rule.classify("1-3") == "other")
    #expect(rule.classify("x") == "other")
  }

  @Test func theVariantComesBeforeTheCodesMessageAndItsSummary() throws {
    let record = DaemonCodeRecord(variant: try rule(field))
    let named = DaemonError(code: "field_too_long", params: ["field": "name"], message: "x")
    #expect(
      DaemonWording.keys(named, record: record)
        == ["daemon.field_too_long.name", "daemon.field_too_long", "daemon.field_too_long.summary"])
    let plain = DaemonError(code: "field_too_long", params: ["field": "title"], message: "x")
    #expect(DaemonWording.keys(plain, record: record) == ["daemon.field_too_long", "daemon.field_too_long.summary"])
    #expect(
      DaemonWording.keys(DaemonError(code: "provider.p.hooks_off", message: "x"), record: nil)
        == ["provider.p.hooks_off", "provider.p.hooks_off.summary"])
  }

  @Test func theRecordReadsWhatTheGeneratorWrites() throws {
    let json = """
      {"variant": {"literals": [], "tree": {"variant": "other"}}, "defaultAccountParams": ["account"],
       "nested": true, "failureAndRemedy": true, "recoveryLine": true, "summaryForDetail": true,
       "detailBlock": true, "recordIds": ["session"]}
      """
    let record = try JSONDecoder().decode(DaemonCodeRecord.self, from: Data(json.utf8))
    #expect(record.variant?.variant(for: [:], os: "macos") == "other")
    #expect(record.defaultAccountParams == ["account"])
    #expect(record.nested)
    #expect(record.failureAndRemedy && record.recoveryLine && record.summaryForDetail && record.detailBlock)
    #expect(record.recordIds == ["session"])
    let empty = try JSONDecoder().decode(DaemonCodeRecord.self, from: Data("{}".utf8))
    #expect(empty == DaemonCodeRecord())
  }

  @Test func aNestedFailureIsWordedUnderItsOwnCodeWithTheInnerReason() {
    let record = DaemonCodeRecord(nested: true)
    let outer = DaemonError(
      code: "launch_failed",
      params: [
        "reason_code": "binary_not_found", "reason": "outer", "inner_reason_code": "shell_environment_timeout",
        "inner_reason": "inner",
      ], message: "x")
    let nested = DaemonWording.nestedFailure(of: outer, record: record)
    #expect(nested?.code == "binary_not_found")
    #expect(nested?.params["reason_code"] == "shell_environment_timeout")
    #expect(nested?.params["reason"] == "inner")
    #expect(nested?.message == "outer")
    #expect(DaemonWording.nestedFailure(of: outer, record: DaemonCodeRecord()) == nil)
  }

  @Test func aNestedFailureWithoutARecordTakesTheReasonAsItsMessage() {
    let outer = DaemonError(
      code: "launch_failed", params: ["reason_code": "store_write_failed", "detail": "full"], message: "x")
    // Record-free (the classification's): no reason is an empty message; with the record, the system's text.
    #expect(DaemonWording.nestedFailure(of: outer)?.message == "")
    #expect(DaemonWording.nestedFailure(of: outer, record: DaemonCodeRecord(nested: true))?.message == "full")
    // A failure naming its own code, or none, nests nothing.
    #expect(DaemonWording.nestedFailure(of: DaemonError(code: "a", params: ["reason_code": "a"], message: "")) == nil)
    #expect(DaemonWording.nestedFailure(of: DaemonError(code: "a", params: ["reason_code": ""], message: "")) == nil)
  }

  @Test func theDesktopsOwnCasesChooseTheCodeAMessageIsWordedUnder() throws {
    #expect(
      DaemonWording.messageCode("project_directory_shared", params: ["project": "p"], record: nil)
        == "project_directory_shared.retryTrash")
    let cause = try rule(
      """
      {"literals": ["unanswered", "unreadable", "busy"], "tree": {"param": "cause",
        "branches": {"=unanswered": {"variant": "unanswered"}, "=unreadable": {"variant": "unreadable"},
          "=busy": {"variant": "busy"}}, "else": {"variant": null}}}
      """)
    let trash = DaemonCodeRecord(variant: cause)
    for variant in ["unanswered", "unreadable"] {
      #expect(
        DaemonWording.messageCode("project_directory_trash_failed", params: ["cause": variant], record: trash)
          == "project_directory_trash_failed.\(variant).retryTrash")
    }
    #expect(
      DaemonWording.messageCode("project_directory_trash_failed", params: ["cause": "busy"], record: trash)
        == "project_directory_trash_failed.busy")
    let timeout = ["shell": "/bin/zsh", "command": "env", "timeout": "10s"]
    #expect(
      DaemonWording.messageCode("shell_environment_timeout", params: timeout, record: nil)
        == "shell_environment_timeout.refused")
    #expect(
      DaemonWording.messageCode("shell_environment_timeout", params: ["shell": "/bin/zsh"], record: nil)
        == "shell_environment_timeout")
    // The keys follow the code it is worded under.
    let refused = DaemonError(code: "shell_environment_timeout", params: timeout, message: "x")
    #expect(DaemonWording.keys(refused, record: nil).first == "daemon.shell_environment_timeout.refused")
  }

  @Test func summaryFirstTriesEachMessagesSummaryBeforeItTheVariantAhead() throws {
    let record = DaemonCodeRecord(variant: try rule(field))
    let named = DaemonError(code: "field_too_long", params: ["field": "name"], message: "x")
    #expect(
      DaemonWording.keys(named, record: record, summaryFirst: true) == [
        "daemon.field_too_long.name.summary", "daemon.field_too_long.name", "daemon.field_too_long.summary",
        "daemon.field_too_long",
      ])
    let plain = DaemonError(code: "permission_denied", message: "x")
    #expect(
      DaemonWording.keys(plain, record: nil, summaryFirst: true)
        == ["daemon.permission_denied.summary", "daemon.permission_denied"])
  }

  @Test func aFailureIsSummarizedForARemedyLineOrForTheSystemsTextShownApart() {
    let detail = DaemonError(code: "permission_denied", params: ["detail": "EACCES"], message: "x")
    let bare = DaemonError(code: "permission_denied", message: "x")
    #expect(DaemonWording.summarizes(detail, record: DaemonCodeRecord(summaryForDetail: true)))
    #expect(!DaemonWording.summarizes(bare, record: DaemonCodeRecord(summaryForDetail: true)))
    #expect(!DaemonWording.summarizes(detail, record: DaemonCodeRecord()))
    #expect(DaemonWording.summarizes(bare, record: DaemonCodeRecord(recoveryLine: true)))
  }

  @Test func aCodeWhoseDetailsAreApartIsSummarizedWhateverItCarries() throws {
    let record = try JSONDecoder().decode(DaemonCodeRecord.self, from: Data(#"{"detailsApart": true}"#.utf8))
    let bare = DaemonError(code: "agent_models_unmatched", params: ["agent": "Codex"], message: "x")
    #expect(DaemonWording.summarizes(bare, record: record))
    #expect(!DaemonWording.summarizes(bare, record: DaemonCodeRecord()))
  }

  @Test func theRemedyLineIsTheCodesOwnElseTheNestedFailuresWhereItStandsForIt() {
    let records: [String: DaemonCodeRecord] = [
      "command_not_found": DaemonCodeRecord(recoveryLine: true),
      "launch_failed": DaemonCodeRecord(nested: true, failureAndRemedy: true),
      "handoff_move_failed": DaemonCodeRecord(nested: true),
    ]
    let has: (String) -> Bool = { $0 == "daemon.command_not_found.recovery" }
    let own = DaemonError(code: "command_not_found", params: ["command": "x"], message: "x")
    let remedy = DaemonWording.remedy(of: own, record: { records[$0] }, has: has)
    #expect(remedy?.key == "daemon.command_not_found.recovery")
    #expect(DaemonWording.remedy(of: own, record: { records[$0] }, has: { _ in false }) == nil)
    let params = ["reason_code": "command_not_found", "command": "x"]
    let launch = DaemonError(code: "launch_failed", params: params, message: "x")
    let nested = DaemonWording.remedy(of: launch, record: { records[$0] }, has: has)
    #expect(nested?.key == "daemon.command_not_found.recovery")
    #expect(nested?.failure.code == "command_not_found")
    let handoff = DaemonError(code: "handoff_move_failed", params: params, message: "x")
    #expect(DaemonWording.remedy(of: handoff, record: { records[$0] }, has: has) == nil)
  }

  @Test func aFailureIsUncataloguedWhereTheTableLacksTheMessageItsRuleChoosesOrItsTextIsTheSystems() throws {
    let has: (String) -> Bool = { ["daemon.agent_order_invalid", "daemon.path_link_refused.other"].contains($0) }
    func uncatalogued(_ code: String, _ params: [String: String] = [:], record: DaemonCodeRecord? = nil) -> Bool {
      DaemonWording.isUncatalogued(DaemonError(code: code, params: params, message: "x"), record: record, has: has)
    }
    #expect(!uncatalogued("agent_order_invalid"))
    #expect(uncatalogued("a_future_code"))
    #expect(uncatalogued("provider.p.from_the_future"))
    // A failure whose only words are the system's, though the table words its code.
    #expect(DaemonWording.isUncatalogued(DaemonError(code: "internal_error", message: "x"), record: nil) { _ in true })
    #expect(
      DaemonWording.isUncatalogued(DaemonError(code: "unexpected_error", message: "x"), record: nil) { _ in true })
    // A variant the rule chooses is the message looked for, not the code's own.
    let refused = try rule(
      """
      {"literals": ["ambiguous"], "tree": {"param": "cause",
        "branches": {"=ambiguous": {"variant": "ambiguous"}}, "else": {"variant": "other"}}}
      """)
    let record = DaemonCodeRecord(variant: refused)
    #expect(!uncatalogued("path_link_refused", ["cause": "unknown"], record: record))
    #expect(uncatalogued("path_link_refused", ["cause": "ambiguous"], record: record))
    // The app's own codes and a failure with no code are its own wording.
    #expect(!uncatalogued("image_too_large"))
    #expect(!uncatalogued(""))
  }

  @Test func anUncataloguedFailureOpensWithTheCauseTheSystemsTextNamesElseAsUnexpected() {
    func key(_ message: String, _ params: [String: String] = [:]) -> String {
      let error = DaemonError(code: "a_future_code", params: params, message: message)
      return DaemonWording.uncataloguedSummaryKey(
        ErrorClassifier(record: { _ in nil }, has: { _ in false }).classify(error))
    }
    #expect(key("daemon words") == "error.unexpected.summary")
    #expect(key("No space left on device (os error 28)") == "error.systemFailure.diskSpace")
    #expect(key("x", ["detail": "Permission denied (os error 13)"]) == "error.systemFailure.access")
    #expect(key("x", ["reason": "Read-only file system (os error 30)"]) == "error.systemFailure.access")
    #expect(key("x", ["errno": "1"]) == "error.systemFailure.access")
    #expect(key("x", ["errno": "28"]) == "error.systemFailure.diskSpace")
    // A signature the desktop reads no cause from names none.
    #expect(key("Missing asset (os error 2)") == "error.unexpected.summary")
    #expect(key("Please retry disk space permissions bug") == "error.unexpected.summary")
    // The params are read before the message, and each text by its first signature.
    #expect(
      key("No space left on device (os error 28)", ["detail": "denied (os error 13)"]) == "error.systemFailure.access")
    #expect(key("(os error 2) then (os error 28)") == "error.unexpected.summary")
    #expect(key("x", ["detail": "(os error 2)"]) == "error.unexpected.summary")
    // A failure the user can act on for another reason says only that the operation did not complete.
    #expect(DaemonWording.uncataloguedSummaryKey(.actionable("refresh")) == "error.systemFailure.other")
  }

  @Test func theUnwordedReasonIsANestedFailuresTextOrATrustReasonsWhereTheAppHasNoWordsForIt() {
    let records: [String: DaemonCodeRecord] = ["launch_failed": DaemonCodeRecord(nested: true)]
    let has: (String) -> Bool = {
      ["daemon.launch_failed", "daemon.agent_order_invalid", "daemon.trust_reason.terminal_write_failed"].contains($0)
    }
    func reason(_ code: String, _ params: [String: String]) -> String? {
      DaemonWording.unwordedReason(
        of: DaemonError(code: code, params: params, message: "x"), record: { records[$0] }, has: has)
    }
    #expect(reason("launch_failed", ["reason_code": "future_code", "reason": "a newer reason"]) == "a newer reason")
    #expect(reason("launch_failed", ["reason_code": "internal_error", "reason": "spawn failed"]) == "spawn failed")
    #expect(reason("launch_failed", ["reason_code": "agent_order_invalid", "reason": "worded"]) == nil)
    #expect(reason("trust_answer_failed", ["reason_code": "future_reason", "reason": "English"]) == "English")
    #expect(reason("trust_not_carried_over", ["reason_code": "future_reason", "reason": "English"]) == "English")
    #expect(reason("trust_answer_failed", ["reason_code": "terminal_write_failed", "reason": "English"]) == nil)
    #expect(reason("trust_answer_failed", ["reason_code": "future_reason"]) == nil)
    // A code that names no trust reason and nests nothing leaves its reason as it is.
    #expect(reason("agent_order_invalid", ["reason_code": "future_reason", "reason": "English"]) == nil)
  }
}
