import Foundation
import OctoboardProtocol

/// Redeeming one of an account's usage limit resets: a port of the stages of the desktop UI's `UseResetCreditDialog`
/// (`docs/product/usage-limit-resets.md`). The dialog asks; after a use that worked it waits for the reading the daemon
/// takes next, holding the meters as they were, then shows the new ones.
public enum ResetCreditFlow {
  public enum Stage: Equatable, Sendable {
    case ask
    /// `frozen` is the reading the meters keep showing, `baseline` the one held when the use was answered, which the
    /// next reading must be newer than.
    case waiting(frozen: ControlOutput.AccountQuota, baseline: ControlOutput.AccountQuota)
    /// `updated` says whether a reading arrived (a failed one, or none within `readingWait`, leaves the old meters).
    case done(updated: Bool, frozen: ControlOutput.AccountQuota)
  }

  /// How long the dialog waits for the reading that follows a use: as long as a reading may take.
  public static let readingWait: Duration = .seconds(60)

  /// What the dialog does with the provider's answer to a use.
  public enum Next: Equatable, Sendable {
    /// The reset worked, or may have: wait for the new reading.
    case wait
    /// The outcome ends the question at once: this notice, then the dialog closes.
    case notice(key: String)
    /// An outcome a newer daemon sent is not known to be a reset: close, claiming nothing.
    case close
  }

  public static func next(after outcome: ControlOutput.ResetCreditOutcome) -> Next {
    switch outcome {
    case .reset, .alreadyRedeemed: .wait
    case .nothingToReset: .notice(key: "quota.resetCredits.nothingToReset")
    case .noCredit: .notice(key: "quota.resetCredits.noCredit")
    case .unrecognized: .close
    }
  }

  /// The stage once a reading arrives: done when it is newer than the baseline, or when it fails where the baseline had
  /// not.
  public static func stage(_ stage: Stage, reading quota: ControlOutput.AccountQuota?) -> Stage {
    guard case .waiting(let frozen, let baseline) = stage, let quota else { return stage }
    if quota.fetchedAt > baseline.fetchedAt || (quota.unavailable != nil && baseline.unavailable == nil) {
      return .done(updated: quota.unavailable == nil, frozen: frozen)
    }
    return stage
  }

  /// The stage when the wait for a reading runs out.
  public static func timedOut(_ stage: Stage) -> Stage {
    if case .waiting(let frozen, _) = stage { .done(updated: false, frozen: frozen) } else { stage }
  }

  /// `use_reset_credit` for an account of `agent` (nil for its default account).
  public static func request(agent: String, account: String?) -> ControlInput.RequestBody {
    .useResetCredit(.init(agent: agent, account: account.map { .value($0) } ?? .null))
  }
}
