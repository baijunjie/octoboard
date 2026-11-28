import OctoboardClient
import SwiftUI

/// The selected device's scheduled tasks, presented as a tab with its own navigation and sheets.
struct HomeScheduledTasksView: View {
  let client: DeviceClient
  @Binding var navigation: NavigationState
  let isActive: Bool
  var onOpenSession: () -> Void
  @State private var sheets = SheetPresenter()
  @Environment(\.localizer) private var appLocalizer

  var body: some View {
    let l = appLocalizer.withDevice(client)
    ScheduledTasksScreen(client: client, navigation: $navigation, isActive: isActive, onOpenSession: onOpenSession)
      .presentingSheets(sheets, localizer: l)
      .environment(\.deviceClient, client)
      .opensLoopbackPages(of: client)
      .environment(\.localizer, l)
  }
}
