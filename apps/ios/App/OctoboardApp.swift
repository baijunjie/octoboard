import Foundation
import OctoboardFeatures
import SwiftUI

@main
struct OctoboardApp: App {
  @UIApplicationDelegateAdaptor(PushApplicationDelegate.self) private var pushDelegate

  #if DEBUG && targetEnvironment(simulator)
    @State private var model = DemoDevices.simulatorModel(info: AppIdentity.info)
  #else
    @State private var model = PushApplicationDelegate.model(info: AppIdentity.info)
  #endif

  var body: some Scene {
    WindowGroup {
      #if DEBUG
        if UserDefaults.standard.bool(forKey: "demo"),
          UserDefaults.standard.string(forKey: "demoToastStyle") == "gallery"
        {
          DemoToastGallery(model: model)
        } else {
          devices
        }
      #else
        devices
      #endif
    }
  }

  private var devices: some View {
    DevicesRoot(model: model) { actions in
      NoDevicesView(actions: actions)
    }
    #if DEBUG
      .demoHoldingLinks(in: model.devices.toasts)
      .task {
        // Apply `-resetState` before installing demo devices.
        LaunchDevices.applyIfRequested(into: model)
        DemoDevices.installIfRequested(into: model)
      }
    #endif
  }
}
