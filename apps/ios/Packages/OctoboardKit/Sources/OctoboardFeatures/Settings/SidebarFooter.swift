import OctoboardClient
import SwiftUI

/// The bar at the foot of the sidebar, in place of the desktop window's rail: the ways into the processes overview
/// (while some process runs), the account usage panel and Settings.
struct SidebarFooter: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  /// Called after the bar selected a session, so a narrow window closes the sidebar.
  var onSelect: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.paneLayout) private var paneLayout
  @Environment(\.scenePhase) private var scenePhase
  /// How many process trees run, read now and then for the button's badge.
  @State private var processes = ProcessCountsModel()

  var body: some View {
    let overview = processes.counts.map { ProcessOverview(counts: $0, store: client.store) }
    HStack(spacing: 4) {
      Spacer(minLength: 0)
      if let overview, overview.total > 0 {
        button("waveform.path.ecg.rectangle", label: l.shared("rail.processes", overview.total)) {
          sheets?.present(
            ActivityDialogs.processes(
              client: client, navigation: $navigation, layout: paneLayout, counts: processes.counts))
        }
        .overlay(alignment: .topTrailing) {
          CountBadge(count: overview.total).offset(x: 2, y: 2).allowsHitTesting(false)
        }
      }
      let enabledTasks = client.scheduledTasks.enabledCount ?? 0
      button(
        "clock",
        label: enabledTasks > 0
          ? l.shared("rail.scheduledTasks.count", String(enabledTasks)) : l.shared("scheduledTasks.label")
      ) {
        sheets?.present(ScheduledTaskDialogs.page(client: client, navigation: $navigation))
      }
      .overlay(alignment: .topTrailing) {
        if enabledTasks > 0 {
          CountBadge(count: enabledTasks).offset(x: 2, y: 2).allowsHitTesting(false)
        }
      }
      button("gauge.with.dots.needle.50percent", label: l.shared("rail.quota")) {
        sheets?.present(ActivityDialogs.quotas(client: client, session: navigation.selectedSession))
      }
      button("gearshape", label: l.shared("settings.title")) {
        sheets?.present(SettingsDialogs.settings(client: client))
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 4)
    // The count is asked for now and then while the window is shown, not while it is in the background.
    .task(id: scenePhase) {
      guard scenePhase == .active else { return }
      await processes.run(client, pace: ProcessCountsModel.background)
    }
  }

  private func button(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .frame(width: 36, height: 36)
        .touchTarget()
    }
    .accessibilityLabel(label)
  }
}
