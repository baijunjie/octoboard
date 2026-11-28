import SwiftUI

#if canImport(UIKit)
  import WebKit
#endif

/// An SVG drawn as its image ("An SVG as an image or as its source" in `docs/product/file-viewer.md`): fitted, never
/// above its own size, on a checkerboard that shows its transparent areas, and zoomed with a pinch and panned. The
/// system has no SVG decoder of its own, so WebKit draws it, as an `<img>` of a page that loads nothing else: an image
/// SVG runs none of its scripts and fetches nothing it refers to, and the page's policy allows only `data:` images.
/// `failed` is called once the image turns out not to decode, for the caller to show the text instead.
struct SVGImageView: View {
  var text: String
  /// The file's name, which names the image for VoiceOver.
  var name: String
  var failed: () -> Void

  var body: some View {
    #if canImport(UIKit)
      SVGWebView(text: text, name: name, failed: failed)
    #else
      Color.clear.onAppear(perform: failed)
    #endif
  }

  /// The page that draws `text`, an SVG, as its only content.
  static func page(_ text: String) -> String {
    let source = "data:image/svg+xml;base64," + Data(text.utf8).base64EncodedString()
    return """
      <!doctype html>
      <html><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=8">
      <meta http-equiv="Content-Security-Policy" \
      content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
      <style>
      html, body { margin: 0; height: 100%; background: transparent; }
      body { display: flex; align-items: center; justify-content: center; }
      img { max-width: 100%; max-height: 100%; display: block;
        background: repeating-conic-gradient(rgba(128,128,128,.25) 0 25%, transparent 0 50%) 0 0 / 16px 16px; }
      img.unsized { width: 100%; height: 100%; object-fit: contain; }
      </style></head>
      <body><img id="image" alt="">
      <script>
      const image = document.getElementById("image");
      const tell = (state) => window.webkit.messageHandlers.svg.postMessage(state);
      image.onload = () => {
        if (image.naturalWidth === 0) image.classList.add("unsized");
        tell("load");
      };
      image.onerror = () => tell("error");
      image.src = "\(source)";
      </script></body></html>
      """
  }
}

#if canImport(UIKit)
  private struct SVGWebView: UIViewRepresentable {
    var text: String
    var name: String
    var failed: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
      let configuration = WKWebViewConfiguration()
      configuration.websiteDataStore = .nonPersistent()
      configuration.userContentController.add(context.coordinator, name: "svg")
      let view = WKWebView(frame: .zero, configuration: configuration)
      view.navigationDelegate = context.coordinator
      view.isOpaque = false
      view.backgroundColor = .clear
      view.scrollView.backgroundColor = .clear
      context.coordinator.observeViewport(view.scrollView)
      view.isAccessibilityElement = true
      view.accessibilityTraits = .image
      return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
      context.coordinator.failed = failed
      view.accessibilityLabel = name
      guard context.coordinator.text != text else { return }
      context.coordinator.text = text
      context.coordinator.allowsLoad = true
      view.loadHTMLString(SVGImageView.page(text), baseURL: nil)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
      coordinator.observations.removeAll()
      view.configuration.userContentController.removeScriptMessageHandler(forName: "svg")
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
      private let fade = NativeScrollEdgeFade()
      var observations: [NSKeyValueObservation] = []

      // Leave WebKit in charge of the zoom delegate and its gestures.
      func observeViewport(_ scroll: UIScrollView) {
        NativeScrollEdgeFade.replaceNativeEffects(in: scroll)
        func observe<Value>(_ key: KeyPath<UIScrollView, Value>) -> NSKeyValueObservation {
          scroll.observe(key, options: [.initial, .new]) { [weak self] view, _ in
            MainActor.assumeIsolated {
              self?.fade.update(view, horizontal: view, vertical: view)
            }
          }
        }
        observations = [
          observe(\.bounds), observe(\.contentOffset), observe(\.contentSize), observe(\.adjustedContentInset),
        ]
      }

      var text: String?
      var failed: () -> Void = {}
      /// Only the page itself loads: anything it would navigate to afterwards is refused.
      var allowsLoad = false

      func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.body as? String == "error" { failed() }
      }

      func webView(
        _: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
      ) {
        let allowed = allowsLoad && action.navigationType == .other
        allowsLoad = false
        decisionHandler(allowed ? .allow : .cancel)
      }

      func webView(_: WKWebView, didFail _: WKNavigation!, withError _: any Error) { failed() }

      func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError _: any Error) { failed() }
    }
  }
#endif
