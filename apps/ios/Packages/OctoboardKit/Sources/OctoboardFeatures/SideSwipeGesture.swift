import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit

  /// The sideways swipe of a narrow window ("What counts as a swipe" in `docs/product/touch-swipes.md`), on a UIKit pan
  /// recognizer so that it can tell a finger from a pen or pointer, notice a second finger, and let content that can
  /// still scroll sideways in the finger's direction take the touch. It recognizes alongside every other gesture and
  /// cancels none of their touches; nothing follows the finger. `onSwipe` gets the physical direction: right or not.
  struct SideSwipeGesture: UIGestureRecognizerRepresentable {
    var onSwipe: (_ right: Bool) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
      Coordinator()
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
          onSwipe(right)
        }
      default:
        break
      }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
      var tracker = SwipeTracker()
      private weak var touchedView: UIView?
      private var touchedPoint: CGPoint?
      private var startsOnControl = false

      func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
      ) -> Bool {
        true
      }

      func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        touchedView = touch.view
        touchedPoint = touch.location(in: nil)
        // A slider takes the drag itself.
        startsOnControl = Self.ancestors(of: touch.view).contains { $0 is UISlider }
        return !startsOnControl
      }

      /// Whether something under the touch can still scroll sideways the way the finger moved, which then scrolls
      /// instead.
      func contentScrolls(right: Bool) -> Bool {
        if let touchedPoint, SideScrollAreas.shared.contains(touchedPoint) { return true }
        for case let scrollView as UIScrollView in Self.ancestors(of: touchedView) {
          let inset = scrollView.adjustedContentInset
          let maxOffset = scrollView.contentSize.width - scrollView.bounds.width + inset.right
          let minOffset = -inset.left
          guard maxOffset > minOffset + 0.5 else { continue }
          let offset = scrollView.contentOffset.x
          if right ? offset > minOffset + 0.5 : offset < maxOffset - 0.5 { return true }
        }
        return false
      }

      private static func ancestors(of view: UIView?) -> [UIView] {
        Array(sequence(first: view, next: { $0?.superview }).compactMap { $0 })
      }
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

  /// Opens and closes the sidebar and the panels by sideways swipes, mirrored under right-to-left languages.
  @ViewBuilder
  func sideSwipes(enabled: Bool, onSwipe: @escaping (SwipeDirection) -> Void) -> some View {
    #if canImport(UIKit)
      if enabled {
        modifier(SideSwipeModifier(onSwipe: onSwipe))
      } else {
        self
      }
    #else
      self
    #endif
  }
}

#if canImport(UIKit)
  private struct SideSwipeModifier: ViewModifier {
    var onSwipe: (SwipeDirection) -> Void
    @Environment(\.layoutDirection) private var layoutDirection

    func body(content: Content) -> some View {
      content.gesture(
        SideSwipeGesture { right in
          onSwipe(SwipeTracker.direction(right: right, rightToLeft: layoutDirection == .rightToLeft))
        })
    }
  }
#endif
