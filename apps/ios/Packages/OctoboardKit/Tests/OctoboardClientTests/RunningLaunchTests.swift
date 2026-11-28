import OctoboardProtocol
import Testing

@testable import OctoboardClient

@Suite struct RunningLaunchTests {
  private let display = ControlOutput.ModelDisplay(
    familyVersion: true, idPrefix: "claude-", aliases: ["opus", "sonnet"], retired: [])
  private let models = [
    ControlOutput.AgentModel(id: "opus", name: "Opus", efforts: ["low", "high"], version: "Opus 5.5"),
    ControlOutput.AgentModel(id: "sonnet", name: "Sonnet", efforts: ["low", "medium"], version: "Sonnet 5.5"),
  ]

  private func launch(_ model: String?, _ effort: String? = nil) -> ControlOutput.Launch {
    ControlOutput.Launch(model: model, effort: effort, compatibility: ["x": true])
  }

  @Test func aModelIdReadsByTheProvidersRule() {
    #expect(RunningLaunch.displayName("claude-opus-5-5", display) == "Opus 5.5")
    #expect(RunningLaunch.displayName("claude-sonnet-5-5-20261001", display) == "Sonnet 5.5")
    #expect(RunningLaunch.displayName("opus", display) == "Opus")
    #expect(RunningLaunch.displayName("opus[1m]", display) == "Opus [1m]")
    #expect(RunningLaunch.displayName("gpt-5", display) == "gpt-5")
    #expect(RunningLaunch.displayName("claude-opus-5-5", nil) == "claude-opus-5-5")
  }

  @Test func thePickersStartOnTheModelTheRecordsShow() throws {
    let running = try session("s1", ["observed_model": "claude-sonnet-5-5", "observed_effort": "medium"])
    let shown = RunningLaunch.shown(
      running, launch: launch("opus", "high"), models: models, defaultModel: nil, display: display)
    #expect(shown.model == "sonnet")
    #expect(shown.effort == "medium")
    #expect(shown.compatibility == ["x": true])
  }

  @Test func theLaunchStaysWhereTheListCannotTellTheModelsApart() throws {
    let unknown = try session("s1", ["observed_model": "claude-haiku-5-5", "observed_effort": "max"])
    let shown = RunningLaunch.shown(
      unknown, launch: launch("opus", "high"), models: models, defaultModel: nil, display: display)
    #expect(shown.model == "opus")
    // An effort the picker does not offer for the model shown is not taken from the records.
    #expect(shown.effort == "high")
    let notListed = RunningLaunch.shown(
      unknown, launch: launch("opus", "high"), models: [], defaultModel: nil, display: display)
    #expect(notListed.model == "opus")
  }

  @Test func anEffortLeftToTheAgentStaysUnset() throws {
    let running = try session("s1", ["observed_model": "claude-sonnet-5-5", "observed_effort": "low"])
    let shown = RunningLaunch.shown(
      running, launch: launch(nil), models: models, defaultModel: "opus", display: display)
    #expect(shown.model == "sonnet")
    #expect(shown.effort == nil)
  }

  @Test func aChangeSendsTheValuesShownFromTheRecordsAndReapplies() {
    var edits = LaunchRules.Overrides()
    edits.effort = .value("low")
    let sent = RunningLaunch.sent(launched: launch("opus", "high"), shown: launch("sonnet", "medium"), edits: edits)
    #expect(sent.edits.model == .value("sonnet"))
    #expect(sent.edits.effort == .value("low"))
    #expect(sent.reapply)

    let plain = RunningLaunch.sent(launched: launch("opus"), shown: launch("opus"), edits: edits)
    #expect(plain.edits.model.isAbsent)
    #expect(!plain.reapply)

    let nothing = RunningLaunch.sent(
      launched: launch("opus"), shown: launch("sonnet"), edits: LaunchRules.Overrides())
    #expect(nothing.edits.isEmpty)
    #expect(!nothing.reapply)
  }
}
