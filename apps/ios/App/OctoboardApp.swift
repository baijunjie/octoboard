import Foundation
import OctoboardFeatures
import SwiftUI

@main
struct OctoboardApp: App {
  @State private var model = AppModel(info: AppIdentity.info)

  var body: some Scene {
    WindowGroup {
      DevicesRoot(model: model) { actions in
        NoDevicesView(actions: actions)
      }
      #if DEBUG
        .task {
          // `-resetState` first, so that what the demo sets up (a session's view, `-demoView`) is not read back from
          // the last launch's settings before they are forgotten.
          LaunchDevices.applyIfRequested(into: model)
          DemoDevices.installIfRequested(into: model)
        }
      #endif
    }
  }
}
