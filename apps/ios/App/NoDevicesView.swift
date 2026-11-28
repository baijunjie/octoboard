import OctoboardFeatures
import SwiftUI

struct NoDevicesView: View {
  let actions: DeviceAddActions

  var body: some View {
    EmptyStateView(lucide: .server, title: Text("placeholder.title"), message: Text("placeholder.message")) {
      VStack(spacing: 12) {
        EmptyStateActionButton(action: actions.scan) {
          Label(LocalizedStringKey("devices.scanQR"), lucide: .scanQrCode)
        }
        EmptyStateActionButton(prominent: false, action: actions.manual) {
          Label(LocalizedStringKey("devices.enterManually"), lucide: .squarePen)
        }
      }
    }
  }
}

#Preview {
  NoDevicesView(actions: DeviceAddActions(scan: {}, manual: {}))
}
