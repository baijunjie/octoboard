import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension Localizer {
  /// A quota window named as a label ("5h", "Weekly").
  func windowLabel(_ label: QuotaWindowLabel) -> String {
    switch label {
    case .key(let key): shared(key)
    case .model(let key, let model): shared(key, isolated(model))
    }
  }

  /// Why a reading failed: the app's wording of its code where it has one, else the daemon's own message.
  func quotaFailure(_ unavailable: ControlOutput.QuotaUnavailable) -> String {
    message(DaemonError(code: unavailable.code, params: unavailable.params, message: unavailable.message))
  }

  /// "expires in 6d 3h" or "expires now".
  func expiresIn(_ expiresAt: Int, now: Int) -> String {
    expiresAt <= now
      ? shared("quota.resetCredits.expiresNow")
      : shared("quota.resetCredits.expiresIn", countdown(until: expiresAt, now: now))
  }

  /// "Expires in 6d 3h" as a sentence of its own.
  func expiryLine(_ expiresAt: Int, now: Int) -> String {
    expiresAt <= now
      ? shared("quota.resetCredits.expiresNowLine")
      : shared("quota.resetCredits.expiresInLine", countdown(until: expiresAt, now: now))
  }

  /// "1 usage limit reset available · expires in 6d 3h": the expiry is the next credit's, left out when it has none or
  /// the list is not known.
  func resetCreditsSummary(_ credits: ControlOutput.ResetCredits, now: Int) -> String {
    let available = shared("quota.resetCredits.available", credits.availableCount)
    guard let expiresAt = QuotaPresentation.nextResetCredit(credits, now: now)?.expiresAt else { return available }
    return shared("quota.resetCredits.summary", available, expiresIn(expiresAt, now: now))
  }

  /// "5h 82% remaining".
  func quotaHeadline(_ label: String, percent: Int) -> String {
    shared("quota.remaining", label, number(percent))
  }
}

/// A small bordered count, green for running things, reading `99+` beyond 99.
struct CountBadge: View {
  var count: Int
  @Environment(\.localizer) private var l

  var body: some View {
    Text(verbatim: count > 99 ? l.shared("rail.countBadgeOverflow") : l.number(count))
      .font(.caption2.weight(.semibold).monospacedDigit())
      .foregroundStyle(.green)
      .padding(.horizontal, 6)
      .padding(.vertical, 1)
      .background(.green.opacity(0.15), in: Capsule())
      .overlay(Capsule().strokeBorder(.green.opacity(0.5), lineWidth: 1))
  }
}
