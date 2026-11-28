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
  var onRedeem: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let usedUp = QuotaRules.exhaustedWindow(reading.quota, now: now) != nil
    VStack(alignment: .leading, spacing: 8) {
      nameLine(usedUp: usedUp)
      QuotaSummary(reading: reading, provider: provider, now: now, usedUp: usedUp)
      // Offered only where the provider declares usage-limit resets, as the desktop window does.
      if provider?.capabilities.resetCredits == true, let credits = reading.quota?.resetCredits {
        resets(credits)
      }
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
        if row.disabled { SoftBadge(l.shared("accountChoice.disabled.reason"), tint: .orange, style: .bordered) }
        if usedUp { SoftBadge(l.shared("quota.usedUp"), tint: .orange, style: .bordered) }
        if let quota, !QuotaPresentation.known(quota.windows).isEmpty {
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

  /// "1 usage limit reset available · expires in 6d 3h" and the button that redeems one.
  private func resets(_ credits: ControlOutput.ResetCredits) -> some View {
    HStack(spacing: 12) {
      Text(verbatim: l.resetCreditsSummary(credits, now: now))
        .font(.subheadline)
        .foregroundStyle(.secondary)
      Spacer(minLength: 0)
      Button(action: onRedeem) {
        Text(verbatim: l.shared("quota.resetCredits.use")).touchTarget()
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
      .accessibilityLabel(l.shared("quota.resetCredits.useFor", l.isolated(name)))
    }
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
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(failure == .stale ? .orange : .secondary)
      }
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
/// that the first reading is on its way, or, for an account that is not logged in, the line saying what to do. A failed
/// read is the note on the account's name line.
struct QuotaSummary: View {
  let reading: QuotaReading
  let provider: ControlOutput.ProviderInfo?
  let now: Int
  var usedUp = false
  @Environment(\.localizer) private var l

  var body: some View {
    switch reading {
    case .loading:
      Text(verbatim: l.shared("quota.loading")).font(.subheadline).foregroundStyle(.secondary)
    case .none:
      EmptyView()
    case .read(let quota):
      let windows = QuotaPresentation.known(quota.windows)
      if windows.isEmpty {
        if QuotaPresentation.isNotLoggedIn(quota), let unavailable = quota.unavailable {
          Text(verbatim: l.quotaFailure(unavailable)).font(.subheadline).foregroundStyle(.secondary)
        } else if quota.unavailable == nil {
          Text(verbatim: l.shared("quota.noReading")).font(.subheadline).foregroundStyle(.secondary)
        }
      } else {
        QuotaMeters(windows: quota.windows, naming: provider?.quotaWindows, now: now, usedUp: usedUp)
      }
    }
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
          VStack(alignment: .leading, spacing: 4) {
            QuotaMeter(window: session, naming: naming, windows: windows, now: now, usedUp: usedUp)
            QuotaMeter(window: weekly, naming: naming, windows: windows, now: now, usedUp: usedUp, thin: true)
          }
        }
      }
    }
  }
}

/// One window: its headline ("5h 82% remaining") with the countdown to its reset at the end of the line, and a bar of
/// what remains beneath, in a neutral grey when the account is used up. `thin` is the slim bar of a window that sits
/// beneath another. The line stays on one line and never cuts the remaining percentage: where it is too short a
/// model's name gives way first, then the countdown, last the rest of the window's name; at an accessibility text size
/// it wraps instead, the countdown on a line of its own (`QuotaHeadline`).
struct QuotaMeter: View {
  let window: ControlOutput.QuotaWindow
  let naming: ControlOutput.QuotaWindowNaming?
  let windows: [ControlOutput.QuotaWindow]
  let now: Int
  var usedUp = false
  var thin = false
  @Environment(\.localizer) private var l

  var body: some View {
    let named = QuotaPresentation.label(window, naming: naming, windows: windows)
    let label = named.map(l.windowLabel) ?? ""
    let percent = QuotaPresentation.remainingPercent(window, now: now)
    let resets = l.resets(window, now: now)
    VStack(alignment: .leading, spacing: 4) {
      QuotaHeadline(label: named, percent: percent, resets: resets)
        .font(thin ? .caption : .subheadline.weight(.medium))
        .foregroundStyle(usedUp || thin ? .secondary : .primary)
      ProgressView(value: Double(percent), total: 100)
        .tint(usedUp ? .gray : .accentColor)
        .scaleEffect(x: 1, y: thin ? 0.7 : 1, anchor: .center)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label)
    .accessibilityValue(
      resets.map { l.shared("quota.meterValueResets", l.number(percent), $0) }
        ?? l.shared("quota.meterValue", l.number(percent)))
  }
}

/// The line above a meter's bar, in pieces that give way in turn where it is too short: a model's name first, then the
/// countdown, last the rest of the window's name. The words around the percentage never shrink, so the percentage is
/// never cut. Where a message's pieces cannot be told apart, the whole headline is one line that is cut at its end; at an
/// accessibility text size the headline wraps instead, with the countdown on a line of its own.
private struct QuotaHeadline: View {
  let label: QuotaWindowLabel?
  let percent: Int
  let resets: String?
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var text: String { label.map(l.windowLabel) ?? "" }

  var body: some View {
    if dynamicTypeSize.isAccessibilitySize {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: l.quotaHeadline(text, percent: percent))
        resetsText
      }
    } else {
      HStack(alignment: .firstTextBaseline, spacing: 0) {
        if let around = MessageSplit.around({ l.quotaHeadline($0, percent: percent) }) {
          piece(around.before, priority: 3, fixed: true)
          name
          piece(around.after, priority: 3, fixed: true)
        } else {
          piece(l.quotaHeadline(text, percent: percent), priority: 2)
        }
        Spacer(minLength: 12)
        resetsText.lineLimit(1).layoutPriority(1)
      }
    }
  }

  @ViewBuilder private var resetsText: some View {
    if let resets { Text(verbatim: resets).font(.caption).foregroundStyle(.secondary) }
  }

  /// The window's name: a model's own window gives its model's name a piece of its own, which gives way before the rest.
  @ViewBuilder private var name: some View {
    if case .model(let key, let model)? = label, let around = MessageSplit.around({ l.shared(key, $0) }) {
      piece(around.before, priority: 2)
      Text(verbatim: l.isolated(model)).lineLimit(1).truncationMode(.tail).layoutPriority(0)
      piece(around.after, priority: 2)
    } else {
      piece(text, priority: 2)
    }
  }

  private func piece(_ text: String, priority: Double, fixed: Bool = false) -> some View {
    Text(verbatim: text).lineLimit(1).truncationMode(.tail).layoutPriority(priority)
      .fixedSize(horizontal: fixed, vertical: false)
  }
}
