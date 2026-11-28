import SwiftUI

struct MultilineInput: View {
  enum Height {
    case lines(ClosedRange<Int>)
    case fixed(Int)
    case growing(from: Int)
    case editor
  }

  let name: String
  @Binding var text: String
  var prompt: String? = nil
  let height: Height

  var body: some View {
    Group {
      switch height {
      case .lines(let range):
        field.lineLimit(range).background { viewport }
      case .fixed(let rows):
        field.lineLimit(rows, reservesSpace: true).background { viewport }
      case .growing(let minimum):
        field.lineLimit(minimum...)
      case .editor:
        TextEditor(text: $text).background { viewport }
      }
    }
    .fieldName(name)
  }

  private var field: some View {
    TextField(name, text: $text, prompt: prompt.map { Text(verbatim: $0) }, axis: .vertical)
  }

  @ViewBuilder private var viewport: some View {
    #if os(iOS)
      InputViewport(empty: text.isEmpty)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    #endif
  }
}

#if os(iOS)
  import UIKit

  /// A vertical TextField does not publish its inner scroll geometry to SwiftUI. Keep its
  /// native sizing, input delegate and selection handling, observing only the local editor.
  private struct InputViewport: UIViewRepresentable {
    let empty: Bool

    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ probe: Probe, context: Context) {
      probe.empty = empty
      probe.setNeedsLayout()
    }

    static func dismantleUIView(_ probe: Probe, coordinator: ()) { probe.attach(nil) }

    final class Probe: UIView {
      var empty = true
      private weak var editor: UITextView?
      private let fade = NativeScrollEdgeFade()
      private var observations: [NSKeyValueObservation] = []
      private var restoreEffects: (() -> Void)?

      override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { attach(nil) } else { setNeedsLayout() }
      }

      override func layoutSubviews() {
        super.layoutSubviews()
        // SwiftUI can lay the background out before it has placed the field.
        DispatchQueue.main.async { [weak self] in
          guard let self, window != nil else { return }
          attach(localEditor())
        }
      }

      private func localEditor() -> UITextView? {
        let center = CGPoint(x: bounds.midX, y: bounds.midY)
        func find(in view: UIView) -> UITextView? {
          guard !view.isHidden, view.bounds.contains(convert(center, to: view)) else { return nil }
          if let input = view as? UITextView { return input.isEditable ? input : nil }
          for child in view.subviews {
            if let input = find(in: child) { return input }
          }
          return nil
        }
        var ancestor = superview
        while let view = ancestor, !(view is UIScrollView), !(view is UIWindow) {
          if let input = find(in: view) { return input }
          if view is UICollectionViewCell { break }
          ancestor = view.superview
        }
        return nil
      }

      func attach(_ input: UITextView?) {
        if input !== editor {
          observations.removeAll()
          NotificationCenter.default.removeObserver(self)
          if let editor { fade.clear(editor) }
          restoreEffects?()
          restoreEffects = nil
          editor = input
          guard let input else { return }
          if #available(iOS 26, *) {
            let top = input.topEdgeEffect.isHidden
            let bottom = input.bottomEdgeEffect.isHidden
            restoreEffects = { [weak input] in
              input?.topEdgeEffect.isHidden = top
              input?.bottomEdgeEffect.isHidden = bottom
            }
            input.topEdgeEffect.isHidden = true
            input.bottomEdgeEffect.isHidden = true
          }
          func observe<Value>(_ key: KeyPath<UITextView, Value>) -> NSKeyValueObservation {
            input.observe(key) { [weak self] _, _ in
              MainActor.assumeIsolated { self?.refresh() }
            }
          }
          observations = [
            observe(\.bounds), observe(\.contentOffset), observe(\.contentSize),
            observe(\.adjustedContentInset), observe(\.selectedRange), observe(\.isScrollEnabled),
          ]
          for name in [
            UITextView.textDidBeginEditingNotification, UITextView.textDidEndEditingNotification,
            UITextView.textDidChangeNotification,
          ] {
            NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: name, object: input)
          }
        }
        refresh()
      }

      @objc private func refresh() {
        guard let editor else { return }
        if empty { fade.clear(editor) } else { fade.updateEditor(editor) }
      }
    }
  }
#endif
