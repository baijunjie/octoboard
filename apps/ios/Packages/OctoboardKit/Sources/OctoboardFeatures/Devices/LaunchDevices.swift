#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardTransport

  /// Real devices set up from launch arguments, for checking the app against a daemon without driving its screens:
  /// `-addDevice <connection details>` saves a device from the text a QR code carries (once per account and machine),
  /// `-connectDevices YES` connects every saved device, `-selectDevice <name>` shows the device of that name (with
  /// `-selectSession <workspace id>/<session id>`, that session selected), `-answerPassword <password>` answers the
  /// password prompts, which the app otherwise asks in a sheet, and `-resetState YES` first forgets every saved
  /// device, every private key the keychain holds and the app's own settings, so each UI test starts the same. Debug
  /// builds only.
  public enum LaunchDevices {
    #if targetEnvironment(simulator)
      /// A scripted simulator-only authenticator for UI tests of the real lock gate.
      public static func ownerAuthenticator() -> any OwnerAuthenticator {
        guard let script = UserDefaults.standard.string(forKey: "testAppLock") else {
          return LocalOwnerAuthenticator()
        }
        return TestOwnerAuthenticator(script)
      }

      private actor TestOwnerAuthenticator: OwnerAuthenticator {
        nonisolated let available: Bool
        private var outcomes: [AuthenticationOutcome]

        init(_ script: String) {
          available = script != "unavailable"
          outcomes = script.split(separator: ",").map { $0 == "succeeded" ? .succeeded : .failed }
        }

        nonisolated func canAuthenticate() -> Bool { available }

        func authenticate(reason: String) async -> AuthenticationOutcome {
          outcomes.isEmpty ? .failed : outcomes.removeFirst()
        }
      }
    #endif

    @MainActor
    public static func applyIfRequested(into model: AppModel, arguments defaults: UserDefaults = .standard) {
      let saved = model.saved
      if defaults.bool(forKey: "resetState") {
        for device in saved.devices { saved.remove(device) }
        saved.forgetEveryKey()
        if let domain = Bundle.main.bundleIdentifier { UserDefaults.standard.removePersistentDomain(forName: domain) }
        model.clientSettings.settings = ClientSettings()
        model.appLock.disabled()
        model.resetRememberedSessions()
      }
      if let text = defaults.string(forKey: "addDevice"), let details = ConnectionDetails(text) {
        let device = details.device()
        if !saved.devices.contains(where: { $0.identity == device.identity }) { saved.save(device) }
      }
      if let password = defaults.string(forKey: "answerPassword") {
        Task { @MainActor in
          while !Task.isCancelled {
            for prompt in saved.prompts {
              if case .password = prompt.kind { saved.answer(prompt.id, password: password) }
            }
            try? await Task.sleep(for: .milliseconds(200))
          }
        }
      }
      if defaults.bool(forKey: "connectDevices") {
        for device in saved.devices { saved.connect(device) }
      }
      if let name = defaults.string(forKey: "selectDevice"),
        let device = saved.devices.first(where: { $0.displayName == name })
      {
        model.openDevice(device)
        if let target = defaults.string(forKey: "selectSession") {
          let id = device.id.rawValue
          let parts = target.split(separator: "/", maxSplits: 1).map(String.init)
          if parts.count == 2 {
            var navigation = model.navigation[id] ?? NavigationState()
            navigation.workspaceID = parts[0]
            navigation.selectedSessions[parts[0]] = parts[1]
            model.navigation[id] = navigation
          }
        }
      }
    }
  }
#endif
