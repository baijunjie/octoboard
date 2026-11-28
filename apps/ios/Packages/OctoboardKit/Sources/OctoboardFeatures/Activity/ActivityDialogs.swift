import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The account usage panel and the processes overview, which the sidebar's footer opens as sheets in place of the
/// desktop window's rail popovers.
public enum ActivityDialogs {
  /// "Account usage" (`docs/product/account-quota-panel.md`), opened on the tab of the selected session's agent.
  @MainActor
  public static func quotas(client: DeviceClient, session: String?) -> SheetRoute {
    SheetRoute(id: "account-usage") { QuotaPanelScreen(client: client, session: session) }
  }

  /// "Processes" (`docs/product/processes-on-the-rail.md`): where the running processes are, each row leading to its
  /// Processes panel. `counts` are what the footer already read, shown until the first reading of the sheet's own.
  @MainActor
  public static func processes(
    client: DeviceClient, navigation: Binding<NavigationState>, layout: PaneLayout,
    counts: [ControlOutput.ProcessCount]?
  ) -> SheetRoute {
    SheetRoute(id: "processes") {
      ProcessesOverviewScreen(client: client, navigation: navigation, layout: layout, counts: counts)
    }
  }
}
