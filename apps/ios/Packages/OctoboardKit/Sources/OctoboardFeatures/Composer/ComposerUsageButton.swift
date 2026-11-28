import OctoboardClient
import OctoboardProtocol
import SwiftUI

struct ComposerUsageButton: View {
  let store: DeviceStore
  let agent: String
  let account: String?
  let open: () -> Void
  @Environment(\.localizer) private var l

  private var accountName: String {
    guard let account else {
      return AccountRecords.defaultName(
        store.settings, agent: agent, fallback: l.shared("settings.accounts.defaultName"))
    }
    return store.settings?.accounts.first { $0.agent == agent && $0.id == account }?.name ?? account
  }

  var body: some View {
    let quota = store.accountQuotas.first { $0.agent == agent && $0.account == account }
    let window = QuotaPresentation.usageWindow(quota)
    let label = window.flatMap {
      QuotaPresentation.label($0, naming: store.provider(agent)?.quotaWindows, windows: quota?.windows ?? [])
    }.map(l.windowLabel)
    // Recompute at reset even if the daemon has not sent another reading.
    let reset = window?.resetsAt.map { Date(epochMilliseconds: $0) }
    TimelineView(.explicit([Date.distantPast] + (reset.map { [$0] } ?? []))) { _ in
      let used = window.map { 100 - QuotaPresentation.remainingPercent($0, now: nowMilliseconds()) }
      let percent = used.map { (Double($0) / 100).formatted(.percent.precision(.fractionLength(0)).locale(l.locale)) }
      let detail = percent.map { l.shared("session.context.used", $0) } ?? l.shared("quota.noReading")
      Button(action: open) {
        ZStack {
          UsageRing(percent: used, lineWidth: 1.75, arc: .tint, track: .secondary.opacity(0.35))
          if let percent {
            Text(verbatim: percent)
              .font(.system(size: 9, weight: .semibold).width(.condensed))
              .lineLimit(1)
              .allowsTightening(true)
              .minimumScaleFactor(0.55)
              .padding(.horizontal, 2.5)
          } else {
            Text(verbatim: "—").font(.system(size: 11, weight: .semibold))
          }
        }
        .foregroundStyle(.tint)
        .frame(width: 24, height: 24)
        .frame(width: touchTargetSide, height: touchTargetSide)
        .contentShape(Rectangle())
      }
      .accessibilityLabel(
        Text(
          verbatim: l.shared(
            "rail.quota.selected", l.isolated(l.providerLabel(agent, store.providers)),
            l.isolated(accountName), [label, detail].compactMap { $0 }.joined(separator: " · "))))
    }
  }
}
