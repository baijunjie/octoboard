import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// One account of the panel: its name and plan, and its quota beneath. An account that is used up recedes, its name and
/// meters muted and a "Limit reached" badge saying so, so the accounts that can still be used stand out.
struct QuotaAccountRow: View {
  let row: QuotaRow
  let reading: QuotaReading
  let name: String
  let provider: ControlOutput.ProviderInfo?
  let now: Int
  @Environment(\.localizer) private var l

  var body: some View {
    let usedUp = QuotaRules.exhaustedWindow(reading.quota, now: now) != nil
    VStack(alignment: .leading, spacing: 8) {
      nameLine(usedUp: usedUp)
      QuotaSummary(reading: reading, provider: provider, now: now, usedUp: usedUp)
    }
    .padding(.vertical, 4)
  }

  private func nameLine(usedUp: Bool) -> some View {
    let quota = reading.quota
    return VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Text(verbatim: name)
          .font(.subheadline.weight(.medium))
          .foregroundStyle(usedUp ? .secondary : .primary)
          .lineLimit(1)
        if let plan = quota?.plan, !plan.isEmpty {
          SoftBadge(QuotaPresentation.planLabel(plan), style: .bordered)
        }
        Spacer(minLength: 0)
      }
      HStack(spacing: 6) {
        if row.disabled {
          SoftBadge(
            l.shared("accountChoice.disabled.reason"), tint: SemanticForeground.warningText.color, style: .bordered)
        }
        if usedUp { SoftBadge(l.shared("quota.usedUp"), tint: SemanticForeground.warningText.color, style: .bordered) }
        if let quota, quota.unavailable == nil, !QuotaPresentation.known(quota.windows).isEmpty {
          Text(verbatim: updated(quota))
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      }
      if let quota, let unavailable = quota.unavailable, let failure = QuotaPresentation.failure(quota) {
        QuotaFailureNote(failure: failure, quota: quota, unavailable: unavailable, now: now)
      }
    }
  }

  private func updated(_ quota: ControlOutput.AccountQuota) -> String {
    let age = RelativeTime.text(quota.fetchedAt, now: Date(epochMilliseconds: now), l)
    return abs(now - quota.fetchedAt) < 60_000 ? l.shared("quota.updatedNow") : l.shared("quota.updated", age)
  }

}

/// A reading that failed: with nothing to show it says usage is unavailable, with the last good windows held it says
/// they are out of date and since when; the failure's words follow.
struct QuotaFailureNote: View {
  let failure: QuotaFailure
  let quota: ControlOutput.AccountQuota
  let unavailable: ControlOutput.QuotaUnavailable
  let now: Int
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Label {
        Text(verbatim: title)
      } icon: {
        (failure == .stale ? LucideIcon.triangleAlert : .circleAlert).view(size: 15).foregroundStyle(
          failure == .stale ? SemanticForeground.warningMark.color : SemanticForeground.dangerMark.color)
      }
      .labelStyle(.compactInline)
      .font(.caption.weight(.medium))
      Text(verbatim: l.quotaFailure(unavailable))
        .font(.caption)
        .foregroundStyle(.secondary)
    }
  }

  private var title: String {
    switch failure {
    case .failed: l.shared("quota.unavailable")
    case .stale:
      l.shared("quota.stale", RelativeTime.text(quota.fetchedAt, now: Date(epochMilliseconds: now), l))
    }
  }
}

/// An account's quota windows as meters, and what stands in their place when there is nothing current to show: the line
/// that the first reading is on its way or that there is none, or, for an account that is not logged in, the line saying
/// what to do. A failed read is the note on the account's name line.
struct QuotaSummary: View {
  let reading: QuotaReading
  let provider: ControlOutput.ProviderInfo?
  let now: Int
  var usedUp = false
  @Environment(\.localizer) private var l

  var body: some View {
    switch reading {
    case .loading:
      notice(l.shared("quota.loading"))
    case .none:
      notice(l.shared("quota.noReading"))
    case .read(let quota):
      let windows = QuotaPresentation.known(quota.windows)
      if windows.isEmpty {
        if QuotaPresentation.isNotLoggedIn(quota), let unavailable = quota.unavailable {
          notice(l.quotaFailure(unavailable))
        } else if quota.unavailable == nil {
          notice(l.shared("quota.noReading"))
        }
      } else {
        QuotaMeters(windows: quota.windows, naming: provider?.quotaWindows, now: now, usedUp: usedUp)
      }
    }
  }

  /// A line in the meters' place, in the size of theirs: smaller than the account's name above.
  private func notice(_ text: String) -> some View {
    Text(verbatim: text).font(.caption).foregroundStyle(.secondary)
  }
}

/// The meters of a set of windows: the 5-hour window and the weekly one share a two-layer meter.
struct QuotaMeters: View {
  let windows: [ControlOutput.QuotaWindow]
  let naming: ControlOutput.QuotaWindowNaming?
  let now: Int
  var usedUp = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      ForEach(QuotaPresentation.meters(windows), id: \.id) { item in
        switch item {
        case .single(let window):
          QuotaMeter(window: window, naming: naming, windows: windows, now: now, usedUp: usedUp)
        case .pair(let session, let weekly):
          VStack(alignment: .leading, spacing: 0) {
            QuotaMeter(window: session, naming: naming, windows: windows, now: now, usedUp: usedUp)
            QuotaMeter(window: weekly, naming: naming, windows: windows, now: now, usedUp: usedUp, headlineBelow: true)
          }
        }
      }
    }
  }
}

/// One window's headline and track, exposed as a single accessible value.
private struct QuotaMeter: View {
  let window: ControlOutput.QuotaWindow
  let naming: ControlOutput.QuotaWindowNaming?
  let windows: [ControlOutput.QuotaWindow]
  let now: Int
  var usedUp = false
  var headlineBelow = false
  @Environment(\.localizer) private var l

  var body: some View {
    let label = QuotaPresentation.label(window, naming: naming, windows: windows).map(l.windowLabel) ?? ""
    let percent = QuotaPresentation.remainingPercent(window, now: now)
    let resets = l.resets(window, now: now)
    let headline = QuotaHeadline(text: l.quotaHeadline(label, percent: percent), resets: resets, usedUp: usedUp)
      .accessibilityHidden(true)
    VStack(alignment: .leading, spacing: 4) {
      if !headlineBelow { headline }
      QuotaTrack(
        remaining: Double(percent) / 100,
        timeLeft: QuotaPresentation.remainingTimeFraction(window, now: now),
        thin: headlineBelow,
        usedUp: usedUp
      )
      if headlineBelow { headline }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label)
    .accessibilityValue(
      resets.map { l.shared("quota.meterValueResets", l.number(percent), $0) }
        ?? l.shared("quota.meterValue", l.number(percent)))
  }
}

private struct QuotaHeadline: View {
  let text: String
  let resets: String?
  let usedUp: Bool
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    if let resets, !dynamicTypeSize.isAccessibilitySize {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
          headline.fixedSize()
          Spacer(minLength: 12)
          countdown(resets).fixedSize()
        }
        stacked
      }
    } else {
      stacked
    }
  }

  private var stacked: some View {
    VStack(alignment: .leading, spacing: 2) {
      headline
      if let resets { countdown(resets) }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  private var headline: some View {
    Text(verbatim: text)
      .font(.caption.weight(.medium))
      .foregroundStyle(usedUp ? .secondary : .primary)
  }

  private func countdown(_ resets: String) -> some View {
    Text(verbatim: resets).font(.caption).foregroundStyle(.secondary)
  }
}

/// The time mark is independent of the fill and stays inside the track's horizontal bounds.
private struct QuotaTrack: View {
  let remaining: Double
  let timeLeft: Double?
  let thin: Bool
  let usedUp: Bool
  @Environment(\.layoutDirection) private var direction

  var body: some View {
    ProgressView(value: remaining)
      .progressViewStyle(.linear)
      .tint(usedUp ? .gray : .accentColor)
      .scaleEffect(x: 1, y: thin ? 0.8 : 1)
      .padding(.vertical, 2)
      .overlay {
        if let timeLeft {
          GeometryReader { geometry in
            let width: CGFloat = 3
            let size = geometry.size
            let position = size.width * (direction == .rightToLeft ? 1 - timeLeft : timeLeft)
            if size.width >= width {
              // Opposing system colors keep the tick visible over both the tint and the empty track.
              Capsule()
                .fill(Color(uiColor: .label))
                .overlay { Capsule().inset(by: 1).fill(Color(uiColor: .systemBackground)) }
                .frame(width: width)
                .position(
                  x: min(max(width / 2, position), size.width - width / 2),
                  y: size.height / 2)
            }
          }
          .environment(\.layoutDirection, .leftToRight)
        }
      }
      .accessibilityHidden(true)
  }
}
