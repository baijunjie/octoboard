import SwiftUI

/// A ring whose arc shows the share in use, clockwise from the top. Without a share only the track is drawn.
struct UsageRing<Arc: ShapeStyle, Track: ShapeStyle>: View {
  let percent: Int?
  let lineWidth: CGFloat
  let arc: Arc
  let track: Track

  var body: some View {
    let ring = Circle().inset(by: lineWidth / 2)
    ZStack {
      ring.stroke(track, lineWidth: lineWidth)
      if let percent {
        ring.trim(from: 0, to: CGFloat(percent) / 100)
          .stroke(arc, lineWidth: lineWidth)
          .rotationEffect(.degrees(-90))
      }
    }
  }
}
