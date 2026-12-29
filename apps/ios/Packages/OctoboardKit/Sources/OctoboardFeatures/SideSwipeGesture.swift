import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit

  /// The device view swipe ("What counts as a swipe" in `docs/product/touch-swipes.md`), on a UIKit pan
  /// recognizer so that it can tell a finger from a pen or pointer, notice a second finger, and let content that can
  /// still scroll sideways in the finger's direction take the touch. It recognizes alongside every other gesture and
  /// cancels none of their touches; nothing follows the finger. `onSwipe` gets the physical direction: right or not.
  struct SideSwipeGesture: UIGestureRecognizerRepresentable {
    var reservedEdge: HorizontalEdge? = nil
    var onSwipe: (_ right: Bool, _ fromEdge: Bool) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
      Coordinator(reservedEdge: reservedEdge)
    }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
      let recognizer = UIPanGestureRecognizer()
      recognizer.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
      recognizer.allowedScrollTypesMask = []
      recognizer.cancelsTouchesInView = false
      recognizer.delaysTouchesBegan = false
      recognizer.delaysTouchesEnded = false
      recognizer.delegate = context.coordinator
      return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
      context.coordinator.reservedEdge = reservedEdge
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
      let coordinator = context.coordinator
      switch recognizer.state {
      case .began:
        coordinator.tracker = SwipeTracker()
        fallthrough
      case .changed:
        let translation = recognizer.translation(in: recognizer.view)
        let before = coordinator.tracker.outcome
        let outcome = coordinator.tracker.move(
          dx: translation.x, dy: translation.y, touches: recognizer.numberOfTouches)
        if before == .undecided, case .swiped(let right) = outcome, !coordinator.contentScrolls(right: right) {
          onSwipe(right, coordinator.startEdge == (right ? .leading : .trailing))
        }
      default:
        break
      }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
      var tracker = SwipeTracker()
      private(set) var startEdge: HorizontalEdge?
      private weak var touch: UITouch?
      private var scrollsLeft = false
      private var scrollsRight = false
      var reservedEdge: HorizontalEdge?
      private let navigation = NavigationStackReference()

      init(reservedEdge: HorizontalEdge?) {
        self.reservedEdge = reservedEdge
      }

      func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
      ) -> Bool {
        true
      }

      func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
      ) -> Bool {
        guard reservedEdge != nil, #available(iOS 26, *) else { return false }
        // The full-width pop waits for a pane swipe. The system's separate edge pop keeps its normal priority.
        navigation.view = gestureRecognizer.view
        return navigation.controller?.interactiveContentPopGestureRecognizer === other
      }

      static func edge(at x: CGFloat, width: CGFloat) -> HorizontalEdge? {
        let inset: CGFloat = 24
        if x < inset { return .leading }
        if width - x < inset { return .trailing }
        return nil
      }

      func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        startEdge = nil
        if let window = touch.window {
          startEdge = Self.edge(at: touch.location(in: window).x, width: window.bounds.width)
          if let reservedEdge, startEdge == reservedEdge { return false }
        }
        self.touch = touch
        let views = Self.ancestors(of: touch.view)
        // Sliders, text selection and the insertion point own their horizontal drags.
        guard
          !views.contains(where: {
            $0 is UISlider || $0 is UITextField || ($0 as? UITextView)?.isEditable == true
          })
        else { return false }

        // Check before the first movement. A short scroll can reach its end before the swipe threshold.
        scrollsLeft = SideScrollAreas.shared.contains(touch.location(in: nil))
        scrollsRight = scrollsLeft
        for case let scroll as UIScrollView in views where scroll.isScrollEnabled {
          let inset = scroll.adjustedContentInset
          let maxOffset = scroll.contentSize.width - scroll.bounds.width + inset.right
          let minOffset = -inset.left
          guard maxOffset > minOffset + 0.5 else { continue }
          if scroll.contentOffset.x > minOffset + 0.5 { scrollsRight = true }
          if scroll.contentOffset.x < maxOffset - 0.5 { scrollsLeft = true }
        }
        return true
      }

      /// A drag that resizes the sidebar starts on the session's content too, and is not a swipe.
      func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        #if os(iOS)
          if let touch, SidebarResize.takes(touch) { return false }
        #endif
        return true
      }

      func contentScrolls(right: Bool) -> Bool {
        right ? scrollsRight : scrollsLeft
      }

      private static func ancestors(of view: UIView?) -> [UIView] {
        Array(sequence(first: view, next: { $0?.superview }).compactMap { $0 })
      }
    }
  }

  /// The stack that owns the touched view's system pop gesture.
  @MainActor
  private final class NavigationStackReference {
    weak var view: UIView?

    var controller: UINavigationController? {
      var responder: UIResponder? = view
      while let next = responder?.next {
        if let owner = next as? UIViewController { return owner.navigationController }
        responder = next
      }
      return nil
    }
  }
#endif

/// The places where SwiftUI content scrolls sideways without a `UIScrollView` under the touch (a chart whose axis
/// scrolls), which the sideways swipe leaves to that content; in window coordinates.
@MainActor
final class SideScrollAreas {
  static let shared = SideScrollAreas()
  private var areas: [UUID: CGRect] = [:]

  func set(_ id: UUID, _ frame: CGRect?) { areas[id] = frame }
  func contains(_ point: CGPoint) -> Bool { areas.values.contains { $0.contains(point) } }
}

private struct ScrollsSideways: ViewModifier {
  @State private var id = UUID()

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { SideScrollAreas.shared.set(id, $0) }
      .onDisappear { SideScrollAreas.shared.set(id, nil) }
  }
}

extension View {
  /// Marks content that scrolls sideways by itself, without a `UIScrollView`, so a sideways swipe starting in it
  /// scrolls it rather than opening or closing a pane.
  func scrollsSideways() -> some View {
    modifier(ScrollsSideways())
  }

  /// Cycles and closes panels by sideways swipes, mirrored under right-to-left languages.
  @ViewBuilder
  func sideSwipes(reservesBackEdge: Bool = false, onSwipe: @escaping (SwipeDirection, Bool) -> Void)
    -> some View
  {
    #if canImport(UIKit)
      modifier(SideSwipeModifier(reservesBackEdge: reservesBackEdge, onSwipe: onSwipe))
    #else
      self
    #endif
  }
}

#if canImport(UIKit)
  private struct SideSwipeModifier: ViewModifier {
    var reservesBackEdge: Bool
    var onSwipe: (SwipeDirection, Bool) -> Void
    @Environment(\.layoutDirection) private var layoutDirection

    func body(content: Content) -> some View {
      content.gesture(
        SideSwipeGesture(
          reservedEdge: reservesBackEdge ? (layoutDirection == .rightToLeft ? .trailing : .leading) : nil
        ) {
          right, fromEdge in
          onSwipe(SwipeTracker.direction(right: right, rightToLeft: layoutDirection == .rightToLeft), fromEdge)
        })
    }
  }
#endif
