import SwiftUI

/// The desktop's spinner (`packages/ui/src/primitives/Spinner.tsx`) in an icon's place: an arc that fades towards its
/// tail, with the line and the outline of a Lucide icon of the same `size`, and scaled with the text as one. It takes
/// the foreground color around it. Get it from `LoadingIndicator.inline`.
struct InlineSpinner: View {
  @ScaledMetric private var size: CGFloat
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(size: CGFloat, relativeTo style: Font.TextStyle = .body) {
    _size = ScaledMetric(wrappedValue: size, relativeTo: style)
  }

  var body: some View {
    Group {
      if reduceMotion {
        InlineSpinnerArc()
      } else {
        MovingDrawing(name: "InlineSpinnerArc", side: size, motion: Self.turn, anchor: .center) { InlineSpinnerArc() }
      }
    }
    .frame(width: size, height: size)
    // It turns clockwise in either reading direction, so its head must not change sides.
    .environment(\.layoutDirection, .leftToRight)
    // VoiceOver reads what it read of the system's spinner, unless the host hides it.
    .accessibilityRepresentation { ProgressView() }
  }

  /// One turn clockwise takes as long as the desktop's.
  static let turn = LoopingMotion(
    period: 0.75, delay: 0, timing: [0, 0, 1, 1],
    frames: [0, 1].map { LoopingMotion.Pose(at: $0, rotate: $0 * 360, scale: 1, x: 0, y: 0, opacity: 1) })
}

/// The arc at rest, in shares of its box.
struct InlineSpinnerArc: View {
  /// Lucide draws lines of 2 in a box of 24, and its own ring has a radius of 9.
  private static let line: CGFloat = 2 / 24
  private static let radius: CGFloat = 9 / 24
  /// The arc runs clockwise from its tail to its head, in shares of a turn from the top.
  static let tail = 0.12
  static let head = 0.97

  var body: some View {
    GeometryReader { geometry in
      let side = min(geometry.size.width, geometry.size.height)
      Circle()
        .inset(by: side * (0.5 - Self.radius))
        .trim(from: Self.tail, to: Self.head)
        .stroke(style: StrokeStyle(lineWidth: side * Self.line, lineCap: .round))
        .mask {
          AngularGradient(
            stops: [
              .init(color: .clear, location: Self.tail),
              .init(color: .black.opacity(0.55), location: 0.5),
              .init(color: .black, location: Self.head - 0.05),
              // The head's round cap reaches past its end.
              .init(color: .black, location: 1),
            ],
            center: .center)
        }
        .rotationEffect(.degrees(-90))
    }
    // It turns clockwise in either reading direction, so its head must not change sides.
    .environment(\.layoutDirection, .leftToRight)
  }
}
