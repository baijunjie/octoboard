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
  /// Covers everything with the lock while `lock` is locked, asking as the app becomes active; locks as the app goes
  /// to the background, so the system's snapshot of the app shows the lock too.
  public func appLockGate(_ lock: AppLock) -> some View {
    modifier(AppLockGate(lock: lock))
  }
}

/// The lock is shown in a window of its own above the app's, alerts included, so it covers the sheets and alerts the
/// app presents too; the app's own content is cleared under it at once, before that window is up, and is hidden from
/// assistive technology meanwhile.
private struct AppLockGate: ViewModifier {
  let lock: AppLock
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
            locked: lock.isLocked,
            content: AnyView(LockedView(lock: lock).environment(\.localizer, l).environment(\.appInfo, info)))
        #endif
      }
      .onChange(of: scenePhase, initial: true) { _, phase in
        switch phase {
        case .background: lock.enteredBackground()
        case .active: Task { await lock.becameActive(reason: l.app("appLock.reason")) }
        default: break
        }
      }
  }
}

#if os(iOS)
  /// Shows `content` in a window above the alerts of the scene it is placed in while `locked`.
  private struct LockWindowHost: UIViewRepresentable {
    let locked: Bool
    let content: AnyView

    func makeUIView(context: Context) -> LockWindowAnchor { LockWindowAnchor() }

    func updateUIView(_ anchor: LockWindowAnchor, context: Context) {
      anchor.content = content
      anchor.locked = locked
      anchor.refresh()
    }

    static func dismantleUIView(_ anchor: LockWindowAnchor, coordinator: ()) {
      anchor.locked = false
      anchor.refresh()
    }
  }

  /// A view in the app's window that finds its scene and keeps the lock's window in it.
  private final class LockWindowAnchor: UIView {
    var locked = false
    var content = AnyView(EmptyView())
    private var lockWindow: UIWindow?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      refresh()
    }

    func refresh() {
      guard locked else {
        guard let lockWindow else { return }
        lockWindow.isHidden = true
        self.lockWindow = nil
        window?.makeKey()
        return
      }
      if let host = lockWindow?.rootViewController as? UIHostingController<AnyView> {
        host.rootView = content
        return
      }
      guard let scene = window?.windowScene else { return }
      let lockWindow = UIWindow(windowScene: scene)
      lockWindow.windowLevel = .alert + 1
      // In the app's appearance, which its own setting may hold apart from the system's.
      lockWindow.overrideUserInterfaceStyle = window?.traitCollection.userInterfaceStyle ?? .unspecified
      let host = UIHostingController(rootView: content)
      // The only thing assistive technology reaches while locked.
      host.view.accessibilityViewIsModal = true
      lockWindow.rootViewController = host
      lockWindow.makeKeyAndVisible()
      self.lockWindow = lockWindow
    }
  }
#endif

/// What the lock shows in place of the app: its name and a button that asks again.
private struct LockedView: View {
  let lock: AppLock
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var info

  var body: some View {
    ZStack {
      Rectangle().fill(.background).ignoresSafeArea()
      VStack(spacing: 16) {
        Image(systemName: "lock.fill")
          .font(.system(size: 44))
          .foregroundStyle(Color.accentColor)
        Text(verbatim: l.app("appLock.title", l.isolated(info.name)))
          .font(.title3.weight(.semibold))
        Button {
          Task { await lock.unlock(reason: l.app("appLock.reason")) }
        } label: {
          Text(verbatim: l.app("appLock.unlock"))
            .padding(.horizontal, 12)
        }
        .buttonStyle(.borderedProminent)
        .disabled(lock.isAuthenticating)
      }
      .padding()
    }
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(.isModal)
  }
}
