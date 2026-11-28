import OctoboardClient
import SwiftUI

#if canImport(LocalAuthentication)
  import LocalAuthentication
#endif

#if os(iOS)
  import UIKit
#endif

/// Face ID, Touch ID or the device passcode, through LocalAuthentication.
public struct LocalOwnerAuthenticator: OwnerAuthenticator {
  public init() {}

  public func canAuthenticate() -> Bool {
    #if canImport(LocalAuthentication)
      LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    #else
      false
    #endif
  }

  public func authenticate(reason: String) async -> AuthenticationOutcome {
    #if canImport(LocalAuthentication)
      let context = LAContext()
      guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return .unavailable }
      do {
        return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
          ? .succeeded : .failed
      } catch {
        return .failed
      }
    #else
      return .unavailable
    #endif
  }
}

extension View {
  /// Covers everything while `lock` is locked, asking as the app becomes active, and while the app is inactive; locks as
  /// the app goes to the background. `settings` give it the app's theme and accent color.
  public func appLockGate(_ lock: AppLock, settings: ClientSettings) -> some View {
    modifier(AppLockGate(lock: lock, settings: settings))
  }
}

/// The lock is shown in a window of its own above the app's, alerts included, so it covers the sheets and alerts the
/// app presents too; while locked, the app's own content is cleared under it at once, before that window is up, and is
/// hidden from assistive technology.
private struct AppLockGate: ViewModifier {
  let lock: AppLock
  let settings: ClientSettings
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var info

  func body(content: Content) -> some View {
    content
      .accessibilityHidden(lock.isLocked)
      .overlay {
        if lock.isLocked {
          Rectangle().fill(.background).ignoresSafeArea().accessibilityHidden(true)
        }
      }
      .background {
        #if os(iOS)
          LockWindowHost(
            lock: lock, locked: lock.isLocked, scheme: settings.theme.colorScheme,
            content: AnyView(
              LockedView(lock: lock)
                // Its window inherits nothing of the app's.
                .modifier(AppAppearance(settings: settings))
                .environment(\.appInfo, info)
                .environment(\.localizer, l)
                .environment(\.locale, l.locale)
                .environment(\.layoutDirection, l.layoutDirection)))
        #endif
      }
      .onChange(of: scenePhase, initial: true) { _, phase in
        if phase == .active { Task { await lock.becameActive(reason: l.app("appLock.reason")) } }
      }
  }
}

#if os(iOS)
  /// Shows `content` in a window above the others of the scene it is placed in, alerts included, while `lock` locks or
  /// covers the app, and tells `lock` as that scene becomes inactive or active, or goes to the background.
  private struct LockWindowHost: UIViewRepresentable {
    let lock: AppLock
    /// Read by the caller, so that this updates as the lock comes and goes.
    let locked: Bool
    let scheme: ColorScheme?
    let content: AnyView

    func makeUIView(context: Context) -> LockWindowAnchor { LockWindowAnchor() }

    func updateUIView(_ anchor: LockWindowAnchor, context: Context) {
      anchor.lock = lock
      anchor.style = UIUserInterfaceStyle(scheme)
      anchor.content = content
      anchor.refresh()
    }

    static func dismantleUIView(_ anchor: LockWindowAnchor, coordinator: ()) {
      anchor.lock = nil
      anchor.refresh()
    }
  }

  /// A view in the app's window that finds its scene and keeps the lock's window in it.
  private final class LockWindowAnchor: UIView {
    var lock: AppLock?
    var style = UIUserInterfaceStyle.unspecified
    var content = AnyView(EmptyView())
    private var lockWindow: UIWindow?
    /// The window that had the keyboard before the lock's: the app's, or the in-app browser's.
    private weak var lockedWindow: UIWindow?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      let center = NotificationCenter.default
      center.removeObserver(self)
      if let scene = window?.windowScene {
        // Heard from the scene rather than through SwiftUI's scene phase, whose update can come after the system has
        // taken its picture of the app.
        center.addObserver(
          self, selector: #selector(willDeactivate), name: UIScene.willDeactivateNotification, object: scene)
        center.addObserver(
          self, selector: #selector(didActivate), name: UIScene.didActivateNotification, object: scene)
        center.addObserver(
          self, selector: #selector(didEnterBackground), name: UIScene.didEnterBackgroundNotification, object: scene)
        // What the scene said before this was here to hear it.
        if scene.activationState == .foregroundActive { lock?.uncover() } else { lock?.willResignActive() }
      }
      refresh()
    }

    @objc private func willDeactivate() {
      lock?.willResignActive()
      refresh()
      lockWindow?.layoutIfNeeded()
    }

    @objc private func didActivate() {
      lock?.uncover()
      refresh()
    }

    @objc private func didEnterBackground() {
      lock?.enteredBackground()
      refresh()
      lockWindow?.layoutIfNeeded()
    }

    func refresh() {
      guard let lock, lock.isLocked || lock.isCovered else {
        guard let lockWindow else { return }
        self.lockWindow = nil
        lockWindow.isHidden = true
        if let lockedWindow, !lockedWindow.isHidden { lockedWindow.makeKey() } else { window?.makeKey() }
        return
      }
      if let lockWindow, let host = lockWindow.rootViewController as? UIHostingController<AnyView> {
        lockWindow.overrideUserInterfaceStyle = style
        host.rootView = content
        return
      }
      guard let scene = window?.windowScene else { return }
      let lockWindow = UIWindow(windowScene: scene)
      lockWindow.windowLevel = .alert + 1
      lockWindow.overrideUserInterfaceStyle = style
      let host = UIHostingController(rootView: content)
      // The only thing assistive technology reaches while it is up; a cover alone gives it nothing.
      host.view.accessibilityViewIsModal = true
      lockWindow.accessibilityViewIsModal = true
      lockWindow.rootViewController = host
      lockedWindow = scene.keyWindow
      // Before it is key: the keyboard leaving can update SwiftUI, and so come back here, within that call.
      self.lockWindow = lockWindow
      // Key, since no window level is above the on-screen keyboard: it goes with the window that had it, and comes back
      // to the same field as that window is key again.
      lockWindow.makeKeyAndVisible()
    }
  }
#endif

/// What the lock shows in place of the app: a lock and, once the app is locked and active, its name and a button that
/// asks again.
private struct LockedView: View {
  let lock: AppLock
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var info

  /// The system's own prompt makes the app inactive as well; the name and the button stay through that one.
  private var asks: Bool { lock.isLocked && (!lock.isCovered || lock.isAuthenticating) }

  var body: some View {
    ZStack {
      Rectangle().fill(.background).ignoresSafeArea()
      ViewThatFits(in: .vertical) {
        content
        // The largest text sizes, where the screen is short.
        ScrollView { content.frame(maxWidth: .infinity) }.scrollEdgeFade()
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(.isModal)
  }

  private var content: some View {
    VStack(spacing: 16) {
      LucideIcon.lockKeyhole.view(size: 44).foregroundStyle(Color.primary)
      // Keep their place while hidden, so the lock does not move as they come and go.
      Group {
        Text(verbatim: l.app("appLock.title", l.isolated(info.name)))
          .font(.title3.weight(.semibold))
        EmptyStateActionButton {
          Task { await lock.unlock(reason: l.app("appLock.reason")) }
        } label: {
          // One word in most languages, which wrapping would break in the middle at the largest text sizes.
          Text(verbatim: l.app("appLock.unlock")).lineLimit(1).minimumScaleFactor(0.5)
        }
        .disabled(lock.isAuthenticating)
      }
      .multilineTextAlignment(.center)
      .opacity(asks ? 1 : 0)
      .accessibilityHidden(!asks)
    }
    .padding()
  }
}
