import QuartzCore
import SwiftUI

/// Keeps the links and the selection of a Textual text working however it came on screen.
///
/// Textual hands the text's layout to the view that takes its taps and selection from an `onChange`, and SwiftUI runs
/// only the first change of a frame. A text that is empty and then filled within one frame, as when a column opens
/// beside another on iPad, leaves that view without any text: a tap finds no link, and a double tap, whose menu reads
/// the selection, crashes. So each change of the layout is followed, in a later frame, by a move too small to see:
/// Textual takes the layout again when the text's place changes, and keeps the selection.
///
/// TODO(gonzalezreal/textual#104, https://github.com/gonzalezreal/textual/pull/104): remove once a release hands over
/// every layout.
struct SelectableTextRefresh: ViewModifier {
  private nonisolated static let distance = 0.01

  private struct Placed: Equatable {
    var layout: Text.Layout
    /// The layout's place within the text. The move shifts it only by rounding, which must not call for another move.
    var origin: CGPoint

    static func == (lhs: Placed, rhs: Placed) -> Bool {
      abs(lhs.origin.x - rhs.origin.x) < 10 * distance && abs(lhs.origin.y - rhs.origin.y) < 10 * distance
        && lhs.layout == rhs.layout
    }
  }

  @State private var moved = false
  @State private var nextFrame = NextFrame()

  func body(content: Content) -> some View {
    content
      .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
        GeometryReader { geometry in
          Color.clear
            .onChange(of: layouts.map { Placed(layout: $0.layout, origin: geometry[$0.origin]) }, initial: true) {
              nextFrame.run { moved.toggle() }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
      }
      .offset(y: moved ? Self.distance : 0)
  }
}

/// Runs an action a frame after the last request for it, so that it never shares a frame with what asked for it. While
/// requests come in every frame, the action waits.
@MainActor private final class NextFrame: NSObject {
  private var action: (() -> Void)?
  private var frames = 0

  func run(_ action: @escaping () -> Void) {
    frames = 0
    guard self.action == nil else { return }
    self.action = action
    // The link holds this object until it is invalidated.
    CADisplayLink(target: self, selector: #selector(tick)).add(to: .main, forMode: .common)
  }

  @objc private func tick(_ link: CADisplayLink) {
    frames += 1
    // The first may be the frame under way.
    guard frames == 2 else { return }
    link.invalidate()
    let action = action
    self.action = nil
    action?()
  }
}
