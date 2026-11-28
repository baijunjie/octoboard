import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// The tap of a list row's button and of the controls beside it. A plain button can fire on release when List has no
/// swipe action for the drag's direction, and a system button also takes the taps that land around it.
struct RowTapStyle: PrimitiveButtonStyle {
  /// What shows the press in place of the row's highlight.
  var pressed: Binding<Bool>?
  @Environment(\.sidebarPress) private var press
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    #if canImport(UIKit)
      if enabled {
        configuration.label.gesture(RowTap(pressed: pressed ?? press, trigger: configuration.trigger))
      } else {
        configuration.label.opacity(0.4)
      }
    #else
      configuration.label.onTapGesture { configuration.trigger() }
    #endif
  }
}

/// A control beside a row's button or another tight target: a tap with `RowTapStyle`, dimmed while pressed.
struct DimmingTapButton<Label: View>: View {
  /// The whole accessible name; the label's own content is not read.
  let name: String
  let action: () -> Void
  @ViewBuilder let label: Label
  @State private var pressed = false

  var body: some View {
    Button(action: action) {
      label.opacity(pressed ? 0.4 : 1)
    }
    .buttonStyle(RowTapStyle(pressed: $pressed))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: name))
    .accessibilityAddTraits(.isButton)
    .accessibilityAction { action() }
  }
}

extension View {
  /// Keeps a tap on a mark from reaching the closest button, which takes one that lands on nothing.
  @ViewBuilder func ignoresTaps() -> some View {
    #if canImport(UIKit)
      contentShape(Rectangle()).gesture(RowTap(pressed: .constant(false)) {})
    #else
      allowsHitTesting(false)
    #endif
  }
}

#if canImport(UIKit)
  /// Track the same touch as the tap. A second long-press gesture can prevent List from scrolling.
  private struct RowTap: UIGestureRecognizerRepresentable {
    @Binding var pressed: Bool
    let trigger: () -> Void

    func makeUIGestureRecognizer(context: Context) -> Recognizer {
      let tap = Recognizer()
      tap.highlight = $pressed
      tap.cancelsTouchesInView = false
      tap.delaysTouchesEnded = false
      return tap
    }

    func handleUIGestureRecognizerAction(_ recognizer: Recognizer, context: Context) {
      trigger()
    }

    final class Recognizer: UITapGestureRecognizer {
      var highlight: Binding<Bool>?
      private var origin = CGPoint.zero

      override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        guard let touch = touches.first else { return }
        origin = touch.location(in: nil)
        highlight?.wrappedValue = true
      }

      override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard let point = touches.first?.location(in: nil) else { return }
        if hypot(point.x - origin.x, point.y - origin.y) > 10 {
          state = .failed
        }
      }

      override func reset() {
        highlight?.wrappedValue = false
        super.reset()
      }
    }
  }
#endif
