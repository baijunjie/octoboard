import OctoboardFeatures
import SwiftUI

struct NoDevicesView: View {
  let actions: DeviceAddActions

  var body: some View {
    EmptyStateView(lucide: .server, title: Text("placeholder.title"), message: Text("placeholder.message")) {
      VStack(spacing: 8) {
        EmptyStateActionButton(action: actions.scan) {
          Label(LocalizedStringKey("devices.scanQR"), lucide: .scanQrCode)
        }
        if let importLink = actions.importLink {
          Button("devices.importFromLink", action: importLink)
            .buttonStyle(.borderless)
            .font(.subheadline)
            .frame(minHeight: 44)
        }
      }
    }
  }
}

#Preview {
  NoDevicesView(actions: DeviceAddActions(scan: {}, importLink: {}))
}
