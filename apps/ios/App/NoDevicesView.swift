import OctoboardFeatures
import SwiftUI

/// What the device list shows with no device: what a device is, the ways to add one, and the agents the app works
/// with.
struct NoDevicesView: View {
  let actions: DeviceAddActions

  var body: some View {
    ContentUnavailableView {
      Label("placeholder.title", systemImage: "desktopcomputer")
    } description: {
      Text(String(format: String(localized: "placeholder.message"), AppIdentity.name))
    } actions: {
      VStack(spacing: 24) {
        AddDeviceButtons(actions: actions)
        AgentMarks()
      }
    }
  }
}

/// Each built-in agent's mark with its name, as the desktop window draws them.
private struct AgentMarks: View {
  /// A mark's side, growing with the footnote text beside it.
  @ScaledMetric(relativeTo: .footnote) private var markSide: CGFloat = 16

  var body: some View {
    ViewThatFits {
      HStack(spacing: 16) { marks }
      VStack(alignment: .leading, spacing: 8) { marks }
    }
    .font(.footnote)
    .foregroundStyle(.secondary)
  }

  private var marks: some View {
    ForEach(GeneratedBrand.agentMarkIDs, id: \.self) { id in
      Label {
        // Looked up by a key made at run time, so not through `LocalizedStringKey`, whose interpolation would make
        // the id an argument of the key.
        Text(verbatim: Bundle.main.localizedString(forKey: "provider.\(id).label", value: nil, table: "Shared"))
      } icon: {
        Image("AgentMark/\(id)")
          .resizable()
          .scaledToFit()
          .frame(width: markSide, height: markSide)
      }
    }
  }
}

#Preview {
  NoDevicesView(actions: DeviceAddActions(scan: {}, paste: {}, manual: {}))
}
