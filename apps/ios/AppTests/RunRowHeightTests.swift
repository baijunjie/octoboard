import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

/// A run's lines are evenly spaced whatever came of it: a failure's Details and a script's output take a line of text
/// each, not a 44 pt row.
@MainActor
@Suite struct RunRowHeightTests {
  private let client = DeviceClient(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"), errors: ErrorCenter())

  @Test func aFailedRunIsAsTallAsAStartedOne() throws {
    let started = try height(#"{"kind": "started", "session": "gone", "started_independent": false}"#)
    let failed = try height(failure())
    #expect(abs(failed - started) <= 1, "failed \(failed), started \(started)")
  }

  @Test func aScriptAddsTwoLinesOfTextToAFailedRun() throws {
    let line = height(Text(verbatim: "One").font(.footnote))
    let script = """
      , "script": {"end": {"kind": "timed_out"}, "stdout_tail": "waiting", "stderr_tail": "", "stdout_cut": false,
        "stderr_cut": false, "condition_held": false}
      """
    let added = try height(failure(script)) - height(failure())
    #expect(abs(added - 2 * (line + NestedDisclosureStyle.compactSpacing)) <= 1, "added \(added), line \(line)")
  }

  /// With the failure's Details open its sentence says how the script ended, so the script's own line is gone.
  @Test(arguments: [
    (#"{"kind": "timed_out"}"#, "script_timed_out"),
    (#"{"kind": "could_not_start", "message": "No such file"}"#, "script_could_not_start"),
  ])
  func theOutputUnderAnOpenFailureIsALineOfText(end: String, code: String) throws {
    let line = height(Text(verbatim: "One").font(.footnote))
    let output = height(try result(end: end, stdout: "waiting", expandedFailureCode: code))
    #expect(abs(output - line) <= 1, "output \(output), line \(line)")
  }

  @Test func aScriptWithNothingToSayTakesNoSpaceUnderAnOpenFailure() throws {
    let line = Text(verbatim: "One").font(.footnote)
    let result = try result(end: #"{"kind": "timed_out"}"#, stdout: "", expandedFailureCode: "script_timed_out")
    let both = VStack(spacing: NestedDisclosureStyle.compactSpacing) {
      line
      result
    }
    #expect(abs(height(both) - height(line)) <= 0.5)
  }

  private func result(end: String, stdout: String, expandedFailureCode: String) throws -> some View {
    let json = """
      {"end": \(end), "stdout_tail": "\(stdout)", "stderr_tail": "", "stdout_cut": false, "stderr_cut": false,
        "condition_held": false}
      """
    let script = try JSONDecoder().decode(ControlOutput.ScriptOutcome.self, from: Data(json.utf8))
    return RunScriptResult(script: script, showCondition: true, expandedFailureCode: expandedFailureCode)
      .font(.footnote)
  }

  private func failure(_ script: String = "") -> String {
    #"{"kind": "failed", "code": "script_timed_out", "params": {"timeout_seconds": "300"}, "message": "Timed out""#
      + script + "}"
  }

  private func height(_ outcome: String) throws -> CGFloat {
    let json = """
      {"id": "r", "task_id": "t", "ran_at": 1, "due_at": null, "trigger": "run_now", "outcome": \(outcome)}
      """
    let run = try JSONDecoder().decode(ControlOutput.ScheduledTaskRun.self, from: Data(json.utf8))
    return height(
      RunRow(client: client, run: run, zone: TaskZone(daemon: "UTC"), busy: false, onOpenSession: { _ in }))
  }

  private func height(_ view: some View) -> CGFloat {
    let hosted = view.environment(\.localizer, Localizer(language: "en")).dynamicTypeSize(.large)
    return UIHostingController(rootView: hosted).sizeThatFits(in: CGSize(width: 340, height: 10_000)).height
  }
}
