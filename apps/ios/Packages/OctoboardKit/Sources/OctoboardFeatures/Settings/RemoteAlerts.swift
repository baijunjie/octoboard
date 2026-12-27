import OctoboardClient

/// Remote alerts in the app: which ones show while it is in front, and where a tapped one leads, as a tapped local
/// notification of a device not connected does. An alert that arrives changes nothing by itself; only a tap connects or
/// navigates, and only to the device that enrolled its binding.
extension AppModel {
  /// How long an alert that arrives in front waits for its daemon to say which session it is about.
  nonisolated private static let lookupLimit = Duration.seconds(2)

  func followRemoteAlerts() {
    notifications.onAccess = { [weak self] allowed in self?.remoteSubscriptions.becameActive(allowed: allowed) }
    notifications.suppressesLocal = { [weak self] device in self?.remoteSubscriptions.suppressesLocal(device) ?? false }
    notifications.presentsObservation = { [weak self] device, observation in
      self?.remoteSubscriptions.presentsLocally(device, observation: observation) ?? false
    }
    notifications.followsTap = { [weak self] device, occurrence in
      self?.remoteSubscriptions.followsTap(on: device, occurrence: occurrence) ?? false
    }
    notifications.showsRemoteAlert = { [weak self] alert in await self?.shows(alert) ?? false }
    notifications.onOpenAlert = { [weak self] alert in self?.open(alert) }
  }

  /// Every alert of a subscribed device shows, except a wait of the session on screen.
  func shows(
    _ alert: RemoteAlert,
    limit: @escaping @Sendable () async -> Void = { try? await Task.sleep(for: AppModel.lookupLimit) }
  ) async -> Bool {
    guard await remoteSubscriptions.presentsRemotely(alert),
      let device = remoteSubscriptions.device(of: alert.binding)
    else { return false }
    guard alert.kind == .waiting, sessionOnScreen(of: device) != nil, let client = client(of: device)
    else { return true }
    let session = await alertRoute.session(of: alert, on: client, limit: limit)
    guard remoteSubscriptions.device(of: alert.binding) == device else { return false }
    guard let session else { return true }
    return sessionOnScreen(of: device) != session
  }

  func open(_ alert: RemoteAlert) {
    guard let device = remoteSubscriptions.device(of: alert.binding),
      remoteSubscriptions.followsTap(on: device, occurrence: alert.occurrence), alertRoute.open(alert, on: device)
    else {
      return
    }
    // Reaching the device may ask for something, which the page would cover.
    loopbackPages.close()
    followAlert()
  }

  /// Takes the tapped notification as far as it goes now: called again as the app is unlocked and as a device connects.
  func followAlert() {
    Task {
      if let (target, device) = alertRoute.target, case .remoteAlert(let alert) = target,
        remoteSubscriptions.device(of: alert.binding) != device
      {
        // The subscription ended since the tap.
        alertRoute.abandon()
        restoreLastDevice()
      }
      switch await alertRoute.advance(unlocked: { !appLock.isLocked }, client: client(of:)) {
      case .wait: break
      case .connect(let device): connect(device)
      case .session(let device, let session): show(device: device, session: session)
      case .task(let device, let task): show(device: device, task: task)
      case .missing: devices.toasts.show(kind: "remoteAlert", localizer.app("remoteNotifications.missing"))
      }
    }
  }

  private func client(of device: String) -> DeviceClient? { devices.devices.first { $0.id == device } }

  private func connect(_ id: String) {
    // A tap can launch the app, and get here before its first screen has loaded the devices.
    saved.loadIfNeeded()
    let client = client(of: id)
    if let client, client.store.hasSnapshot {
      switch client.state {
      // The connection dropped while the app was suspended and comes back by itself.
      case .reconnecting where !client.state.offersRetry, .connecting, .connected: return
      default: break
      }
    }
    let device = saved.device(clientID: id)
    guard client != nil || device != nil else {
      alertRoute.abandon()
      restoreLastDevice()
      return
    }
    spendLaunch()
    homeTab = .devices
    if let client { openDevice(client, manualRetry: false) } else if let device { openDevice(device) }
  }
}
