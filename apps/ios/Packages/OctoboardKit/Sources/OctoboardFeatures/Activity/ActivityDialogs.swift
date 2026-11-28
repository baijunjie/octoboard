import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The processes overview, which the sidebar opens as a sheet.
public enum ActivityDialogs {
  /// "Processes" (`docs/product/processes-on-the-rail.md`): where the running processes are, each row leading to its
  /// Processes panel. `counts` are what the footer already read, shown until the first reading of the sheet's own.
  @MainActor
  public static func processes(
    client: DeviceClient, navigation: Binding<NavigationState>,
    counts: [ControlOutput.ProcessCount]?
  ) -> SheetRoute {
    SheetRoute(id: "processes") {
      ProcessesOverviewScreen(client: client, navigation: navigation, counts: counts)
    }
  }
}
