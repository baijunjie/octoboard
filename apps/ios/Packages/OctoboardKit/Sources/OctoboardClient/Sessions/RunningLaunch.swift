import Foundation
import OctoboardProtocol

/// What the Change model dialog starts on and sends ("Model and reasoning effort" in
/// `docs/product/model-and-reasoning-effort.md`): the pair the session runs with as its agent's records show it, where
/// that differs from what it is launched with.
public enum RunningLaunch {
  /// A short name for a model id, by how the provider's `display` rule reads one: with `familyVersion`, an id of the
  /// shape `<vendor>-<family>-<major>-<minor>` (`acme-swift-2-1`) reads "Swift 2.1", and an alias the rule lists
  /// (`swift`) reads "Swift". Any other id, and one of a shape not known, is shown as it is, as is every id of a
  /// provider without a rule.
  public static func displayName(_ model: String, _ display: ControlOutput.ModelDisplay?) -> String {
    guard let display else { return model }
    // A context-window suffix (`swift[1m]`) stays on the end of the name it qualifies.
    if let match = model.wholeMatch(of: /(.+?)(\[[^\]]+\])/) {
      let base = String(match.output.1)
      let name = displayName(base, display)
      return name == base ? model : "\(name) \(match.output.2)"
    }
    if display.aliases.contains(model) { return capitalized(model) }
    guard display.familyVersion else { return model }
    guard let prefix = display.idPrefix ?? model.prefixMatch(of: /[a-z]+-/).map({ String($0.output) }),
      model.hasPrefix(prefix),
      let match = model.dropFirst(prefix.count).wholeMatch(of: /([a-z]+)((?:-\d{1,2})+)(?:-\d{8})?/)
    else { return model }
    let version = match.output.2.dropFirst().replacingOccurrences(of: "-", with: ".")
    return "\(capitalized(String(match.output.1))) \(version)"
  }

  private static func capitalized(_ word: String) -> String {
    word.prefix(1).uppercased() + word.dropFirst()
  }

  /// The pair the pickers start on: `launch`, what the session is launched with, except where its records show it
  /// running with something else, so the pickers name the model the session row shows and the launch value can be
  /// picked as a change. The observed model is read as one of `models`: the one whose id it is, or the one whose
  /// version is its short name. It replaces the launch model only when that one, or `defaultModel` where the launch
  /// names none, is known to be a different model. The observed effort replaces the launch one only where the effort
  /// picker offers it for the model shown, and an effort the launch leaves to the agent stays unset, since the observed
  /// one may be that very default. The compatibility switches are `launch`'s own.
  public static func shown(
    _ session: ControlOutput.Session, launch: ControlOutput.Launch, models: [ControlOutput.AgentModel],
    defaultModel: String?, display: ControlOutput.ModelDisplay?
  ) -> ControlOutput.Launch {
    let observed = session.observedModel
    let name = observed.map { displayName($0, display) }
    let runs = { (model: ControlOutput.AgentModel) in
      model.id == observed || (model.version != nil && model.version == name)
    }
    let launched = models.first { $0.id == (launch.model ?? defaultModel) }
    let running = launched.flatMap { runs($0) ? nil : models.first(where: runs) }
    let model = running?.id ?? launch.model
    var shown = launch
    shown.model = model
    if launch.effort != nil, let effort = session.observedEffort,
      LaunchRules.effortLevels(models, model: model ?? defaultModel).levels.contains(effort)
    {
      shown.effort = effort
    }
    return shown
  }

  /// What a confirmed change sends: the user's `edits`, and with them each untouched model or effort the pickers show
  /// (`shown`) that is not what the session is launched with (`launched`), so the restart gives every value the dialog
  /// showed; `reapply` is set when any is, since the session's process runs what the records show and a pick of the
  /// launch value still has to reach it. Nothing is sent from the records without an edit.
  public static func sent(
    launched: ControlOutput.Launch, shown: ControlOutput.Launch, edits: LaunchRules.Overrides
  ) -> (edits: LaunchRules.Overrides, reapply: Bool) {
    guard !edits.isEmpty else { return (edits, false) }
    var sent = edits
    if shown.model != launched.model, sent.model.isAbsent { sent.model = shown.model.map { .value($0) } ?? .null }
    if shown.effort != launched.effort, sent.effort.isAbsent { sent.effort = shown.effort.map { .value($0) } ?? .null }
    return (sent, shown.model != launched.model || shown.effort != launched.effort)
  }
}
