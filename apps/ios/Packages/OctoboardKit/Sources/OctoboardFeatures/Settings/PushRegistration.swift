import OctoboardClient
import UIKit

/// UIKit may also deliver a replacement token after the initial registration finished.
@MainActor
public final class PushApplicationDelegate: NSObject, UIApplicationDelegate {
  private static var registrar: PushRegistration?

  public static func model(info: AppInfo) -> AppModel {
    let bundle = Bundle.main
    guard bundle.object(forInfoDictionaryKey: "OctoboardPushEnabled") as? String == "YES",
      let topic = bundle.bundleIdentifier,
      let origin = bundle.object(forInfoDictionaryKey: "OctoboardPushOrigin") as? String,
      SignedRelay.validOrigin(origin),
      let aps = bundle.object(forInfoDictionaryKey: "OctoboardPushEnvironment") as? String,
      let environment = ["development": PushEnvironment.sandbox, "production": .production][aps]
    else { return AppModel(info: info) }
    let registrar = PushRegistration(topic: topic, environment: environment)
    self.registrar = registrar
    let session = RelaySession()
    let services = RemoteNotificationServices(
      approved: [RemoteCapability(origin: origin, topic: topic, environment: environment)],
      host: DaemonRemoteHost(), registrar: registrar, keys: KeychainInstallationKey()
    ) { origin, key in SignedRelay(origin: origin, key: key, send: session.send) }
    let model = AppModel(info: info, remoteNotifications: services)
    registrar.subscriptions = model.remoteSubscriptions
    return model
  }

  public func application(
    _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    Self.registrar?.finish(deviceToken.isEmpty ? nil : PushToken(deviceToken))
  }

  public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    Self.registrar?.finish(nil)
  }
}

@MainActor
final class PushRegistration: PushRegistrar {
  let topic: String
  let environment: PushEnvironment
  weak var subscriptions: RemoteSubscriptions?
  private var waiting: [CheckedContinuation<PushToken?, Never>] = []
  private var deadline: Task<Void, Never>?
  private let request: () -> Void

  init(
    topic: String, environment: PushEnvironment,
    request: @escaping () -> Void = { UIApplication.shared.registerForRemoteNotifications() }
  ) {
    self.topic = topic
    self.environment = environment
    self.request = request
  }

  func register() async -> PushToken? {
    await withCheckedContinuation { continuation in
      waiting.append(continuation)
      guard waiting.count == 1 else { return }
      deadline = Task { [weak self] in
        do { try await Task.sleep(for: .seconds(30)) } catch { return }
        self?.finish(nil)
      }
      request()
    }
  }

  func finish(_ token: PushToken?) {
    deadline?.cancel()
    deadline = nil
    if waiting.isEmpty, let token { subscriptions?.received(token) }
    let pending = waiting
    waiting.removeAll()
    for continuation in pending { continuation.resume(returning: token) }
  }
}
