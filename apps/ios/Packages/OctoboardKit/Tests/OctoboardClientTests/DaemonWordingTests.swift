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
       "recordIds": ["session"]}
      """
    let record = try JSONDecoder().decode(DaemonCodeRecord.self, from: Data(json.utf8))
    #expect(record.variant?.variant(for: [:], os: "macos") == "other")
    #expect(record.defaultAccountParams == ["account"])
    #expect(record.nested)
    #expect(record.failureAndRemedy && record.recoveryLine && record.summaryForDetail)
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
}
