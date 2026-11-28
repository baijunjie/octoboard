import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// Where the labels above a question's fields stand, for scrolling to a field. `ScrollViewProxy` reaches a form's rows
/// and not its headers, where the labels are, so it brings the row and the scroll view then uncovers the label.
@MainActor final class QuestionLabels {
  #if canImport(UIKit)
    private let places = NSMapTable<NSString, UIView>.strongToWeakObjects()

    fileprivate func set(_ view: UIView, for field: String) { places.setObject(view, forKey: field as NSString) }
  #endif

  /// Scrolls to a field, with its label from its first line on, or to the control where it has none. Returns once the
  /// field is in place.
  func reveal(_ field: String, with scroll: ScrollViewProxy) async {
    scroll.scrollTo(field, anchor: .center)
    #if canImport(UIKit)
      // The rows on the way take their own heights as they come in, which moves the label once more.
      for _ in 0..<3 {
        try? await Task.sleep(for: .milliseconds(30))
        uncover(field)
      }
    #endif
  }

  #if canImport(UIKit)
    private func uncover(_ field: String) {
      guard let label = places.object(forKey: field as NSString), label.window != nil else { return }
      let views = sequence(first: label as UIView, next: { $0.superview })
      guard let scroll = views.lazy.compactMap({ $0 as? UIScrollView }).first(where: { $0.isScrollEnabled }) else {
        return
      }
      scroll.layoutIfNeeded()
      let top = label.convert(label.bounds, to: scroll).minY - 8 - scroll.adjustedContentInset.top
      if top < scroll.contentOffset.y {
        scroll.contentOffset.y = max(top, -scroll.adjustedContentInset.top)
      }
    }
  #endif
}

extension View {
  /// Marks a field's label for `QuestionLabels.reveal`.
  @ViewBuilder func questionLabel(_ field: String, in labels: QuestionLabels) -> some View {
    #if canImport(UIKit)
      background(Place(field: field, labels: labels).accessibilityHidden(true))
    #else
      self
    #endif
  }
}

#if canImport(UIKit)
  private struct Place: UIViewRepresentable {
    let field: String
    let labels: QuestionLabels

    func makeUIView(context: Context) -> UIView {
      let view = UIView()
      view.isUserInteractionEnabled = false
      return view
    }

    func updateUIView(_ view: UIView, context: Context) { labels.set(view, for: field) }
  }
#endif
