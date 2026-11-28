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
    Text(verbatim: l.countBadge(count))
      .font(.caption2.weight(.semibold).monospacedDigit())
      .foregroundStyle(SemanticForeground.successText.color)
      .padding(.horizontal, 6)
      .padding(.vertical, 1)
      .background(SemanticForeground.successText.color.opacity(0.15), in: Capsule())
      .overlay(Capsule().strokeBorder(SemanticForeground.successText.color.opacity(0.5), lineWidth: 1))
  }
}
