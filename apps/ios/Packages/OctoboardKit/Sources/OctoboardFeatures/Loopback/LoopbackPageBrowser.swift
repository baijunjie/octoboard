import OctoboardClient
import OctoboardTransport
import SwiftUI

#if os(iOS)
  import SafariServices
#endif

extension EnvironmentValues {
  /// The page of a device's own loopback open in the in-app browser.
  @Entry var loopbackPages: LoopbackPages? = nil
}

extension View {
  /// Opens a link under this view that leads to the loopback of `client`'s machine through the device's connection, in
  /// the in-app browser. Every other link goes where it went without this.
  func opensLoopbackPages(of client: DeviceClient) -> some View {
    modifier(LoopbackLinks(client: client))
  }

  /// Shows the wait before a page and why it did not open, or was closed, over this presentation while it is the front
  /// one.
  func loopbackPageNotices(isFront: Bool) -> some View {
    modifier(LoopbackPageNotices(isFront: isFront))
  }

  /// Shows the open page in the in-app browser, over everything this scene presents but the app lock. Applied once, at
  /// the app's root. `scheme` is the appearance the app's own setting holds it in, if any;
  /// `covered`, whether the app lock or its cover is over the page.
  func loopbackPageBrowser(_ pages: LoopbackPages, scheme: ColorScheme?, covered: Bool) -> some View {
    modifier(LoopbackPageBrowser(pages: pages, scheme: scheme, covered: covered))
  }
}

private struct LoopbackLinks: ViewModifier {
  let client: DeviceClient
  @Environment(\.openURL) private var openURL
  @Environment(\.loopbackPages) private var pages

  func body(content: Content) -> some View {
    let (client, openURL, pages) = (client, openURL, pages)
    content.environment(
      \.openURL,
      OpenURLAction { url in
        if let pages, let address = LoopbackAddress(url) {
          Task { await pages.open(address, on: client) }
        } else {
          openURL(url)
        }
        return .handled
      })
  }
}

private struct LoopbackPageNotices: ViewModifier {
  let isFront: Bool
  @Environment(\.loopbackPages) private var pages
  @Environment(\.localizer) private var l
  @Environment(\.deviceClient) private var client
  /// The failure as this presentation says it, made once: the alert knows it by its id.
  @State private var alert: DialogFailure?

  func body(content: Content) -> some View {
    let loading = pages?.isOpening == true ? LoadingRequest(message: l.shared("common.loading")) : nil
    content
      .transformPreference(LoadingRequest.self) { request in
        if request == nil { request = loading }
      }
      // On a view of its own: at the app's root no device is in the environment, which a report of the failure names.
      .background {
        Color.clear
          .dialogFailure(acknowledged)
          .environment(\.deviceClient, pages?.failedClient ?? client)
      }
      .onChange(of: isFront ? pages?.failure : nil, initial: true) { _, failure in
        alert = failure.map { l.loopbackPageFailure($0) }
      }
  }

  private var acknowledged: Binding<DialogFailure?> {
    Binding(
      get: { alert },
      set: {
        guard $0 == nil else { return }
        alert = nil
        pages?.acknowledgeFailure()
      })
  }
}

private struct LoopbackPageBrowser: ViewModifier {
  let pages: LoopbackPages
  let scheme: ColorScheme?
  let covered: Bool
  @Environment(\.scenePhase) private var scenePhase
  @State private var wasInBackground = false

  func body(content: Content) -> some View {
    content
      #if os(iOS)
        .background {
          BrowserWindowHost(page: pages.page, scheme: scheme, covered: covered, onPresented: pages.browserPresented) {
            pages.close()
          }
        }
      #endif
      .onChange(of: scenePhase) { _, phase in
        if phase == .background { wasInBackground = true }
        guard phase == .active, wasInBackground else { return }
        wasInBackground = false
        Task { await pages.returnedToForeground() }
      }
  }
}

extension Localizer {
  /// Why a page of a device's loopback did not open, or was closed, with its remedy. The port is read digit by digit, so
  /// it takes no thousands separator.
  func loopbackPageFailure(_ failure: LoopbackPages.Failure) -> DialogFailure {
    let title = failure.closedPage ? app("loopbackPage.closedTitle") : shared("externalLink.unavailableTitle")
    let named = ["port": String(failure.port), "name": failure.device]
    let message: String
    switch failure.reason {
    case .unreachable(.nothingListening):
      message = shared("remoteForward.nothingListening", named: named)
    case .unreachable(.forwardingRefused):
      message = [app("loopbackPage.refused", isolated(failure.device)), shared("error.recovery.forwardRefused")]
        .joined(separator: "\n\n")
    case .unreachable(.disconnected):
      // The remedy names the connection banner's button.
      let remedy = shared("error.recovery.connection", shared("connection.retry"))
      message = [shared("remoteForward.disconnected", named: named), remedy].joined(separator: "\n\n")
    case .unreachable(.directUnsupported): message = app("direct.loopback")
    case .portTaken:
      message = app("loopbackPage.portTaken")
    case .unreachable(.failed(let detail)):
      return DialogFailure(title: title, error: DaemonError(code: "", message: detail))
    }
    return DialogFailure(title: title, message: message)
  }
}

#if os(iOS)
  /// Shows a page in Safari's own view, which plays media full screen, scrubs it and runs a page as Safari does. It has
  /// a window of its own above the app's: a sheet that closes under it does not take it along, and a prompt that comes
  /// meanwhile is presented under it.
  private struct BrowserWindowHost: UIViewRepresentable {
    let page: LoopbackPages.Page?
    let scheme: ColorScheme?
    let covered: Bool
    let onPresented: (UUID) -> Void
    let onClose: () -> Void

    func makeUIView(context: Context) -> BrowserWindowAnchor { BrowserWindowAnchor() }

    func updateUIView(_ anchor: BrowserWindowAnchor, context: Context) {
      anchor.onPresented = onPresented
      anchor.onClose = onClose
      anchor.page = page
      anchor.style = UIUserInterfaceStyle(scheme)
      anchor.covered = covered
      anchor.refresh()
    }

    static func dismantleUIView(_ anchor: BrowserWindowAnchor, coordinator: ()) {
      anchor.page = nil
      anchor.refresh()
    }
  }

  /// A view in the app's window that finds its scene and keeps the browser's window in it.
  private final class BrowserWindowAnchor: UIView, @MainActor SFSafariViewControllerDelegate {
    var page: LoopbackPages.Page?
    var style = UIUserInterfaceStyle.unspecified
    var covered = false
    var onPresented: (UUID) -> Void = { _ in }
    var onClose: () -> Void = {}
    private var shown: (page: LoopbackPages.Page, window: UIWindow)?
    /// The windows whose browser is still coming in, which UIKit takes off only once it is there.
    private var arriving: Set<UIWindow> = []

    override func didMoveToWindow() {
      super.didMoveToWindow()
      refresh()
    }

    func refresh() {
      if let shown, shown.page != page {
        self.shown = nil
        dismiss(shown.window)
      }
      if let shown { update(shown.window) }
      guard let page, shown == nil, let window, let scene = window.windowScene else { return }
      let browserWindow = UIWindow(windowScene: scene)
      browserWindow.windowLevel = .normal + 1
      update(browserWindow)
      let root = UIViewController()
      browserWindow.rootViewController = root
      // The keyboard of a field under the page would stay over it.
      window.endEditing(true)
      browserWindow.isHidden = false
      // Not while the app lock's window has the keyboard.
      if window.isKeyWindow { browserWindow.makeKey() }
      let configuration = SFSafariViewController.Configuration()
      // A page under development keeps its own header in view.
      configuration.barCollapsingEnabled = false
      let browser = SFSafariViewController(url: page.url, configuration: configuration)
      browser.dismissButtonStyle = .close
      browser.modalPresentationStyle = .fullScreen
      browser.delegate = self
      shown = (page, browserWindow)
      arriving.insert(browserWindow)
      root.present(browser, animated: true) {
        self.arriving.remove(browserWindow)
        if self.shown?.window !== browserWindow { self.dismiss(browserWindow) } else { self.onPresented(page.id) }
      }
    }

    private func update(_ browserWindow: UIWindow) {
      browserWindow.overrideUserInterfaceStyle = style
      // Assistive technology reaches nothing of the app under the page, nor the page under the app lock.
      browserWindow.accessibilityViewIsModal = !covered
      browserWindow.accessibilityElementsHidden = covered
    }

    /// Takes the browser off, then its window. Its Close button has already started taking it off.
    private func dismiss(_ browserWindow: UIWindow) {
      guard !arriving.contains(browserWindow) else { return }
      let finish = { [weak self] in
        let hadKeyboard = browserWindow.isKeyWindow
        browserWindow.isHidden = true
        if let self, hadKeyboard { (self.shown?.window ?? self.window)?.makeKey() }
      }
      let root = browserWindow.rootViewController
      if let root, let browser = root.presentedViewController, !browser.isBeingDismissed {
        // From below the browser, so that what it presents itself, such as its share sheet, goes with it.
        root.dismiss(animated: true, completion: finish)
      } else if let coordinator = root?.transitionCoordinator {
        coordinator.animate(alongsideTransition: nil) { _ in finish() }
      } else {
        finish()
      }
    }

    func safariViewControllerDidFinish(_ controller: SFSafariViewController) { onClose() }
  }
#endif
