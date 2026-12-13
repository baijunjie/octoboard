import SwiftUI

/// Lays its subviews in a row by the space there is, wrapping to the next line when one does not fit. A subview wider
/// than the whole line is offered that width, so a group of its own (a flow too) wraps within it, and a subview that
/// draws nothing takes no place and no spacing. Each subview stands within its line by `alignment` (the badge beside a
/// taller button centred, say): its top, its centre or its bottom. With `trailingLast`, the flow takes the whole width
/// offered and its last subview, where it stays on the first line, stands at the line's end. The same subviews in
/// every arrangement, so their state stays as the space changes.
struct FlowLayout: Layout {
  var spacing: CGFloat = 8
  var alignment: LineAlignment = .center
  var trailingLast = false

  /// Where a subview stands within a line taller than it.
  enum LineAlignment {
    case top, center, bottom
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let arranged = arrange(proposal.width ?? .infinity, count: subviews.count) { subviews[$0].sizeThatFits($1) }
    let width = proposal.width.map { trailingLast ? $0 : min($0, arranged.size.width) } ?? arranged.size.width
    return CGSize(width: width, height: arranged.size.height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let frames = arrange(bounds.width, count: subviews.count) { subviews[$0].sizeThatFits($1) }.frames
    for (index, frame) in frames.enumerated() {
      subviews[index].place(
        at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
    }
  }

  /// The flow's size and each of its `count` subviews' frame within `width`, a subview's size given by `measure` (its
  /// index and the size offered).
  func arrange(
    _ width: CGFloat, count: Int, measure: (Int, ProposedViewSize) -> CGSize
  ) -> (size: CGSize, frames: [CGRect]) {
    var frames: [CGRect] = []
    // Each line's top and height, and the line each frame stands on (-1 for one that draws nothing), for placing a
    // frame within its line once the line is complete.
    var lines: [(top: CGFloat, height: CGFloat)] = []
    var lineOf: [Int] = []
    var x: CGFloat = 0
    var y: CGFloat = 0
    var rowHeight: CGFloat = 0
    var widest: CGFloat = 0
    for index in 0..<count {
      var size = measure(index, .unspecified)
      if size.width > width { size = measure(index, ProposedViewSize(width: width, height: nil)) }
      guard size.width > 0 else {
        frames.append(CGRect(origin: CGPoint(x: x, y: y), size: .zero))
        lineOf.append(-1)
        continue
      }
      if x > 0, x + size.width > width {
        lines.append((y, rowHeight))
        x = 0
        y += rowHeight + spacing
        rowHeight = 0
      }
      frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
      lineOf.append(lines.count)
      x += size.width + spacing
      rowHeight = max(rowHeight, size.height)
      widest = max(widest, x - spacing)
    }
    lines.append((y, rowHeight))
    for index in frames.indices where lineOf[index] >= 0 {
      let line = lines[lineOf[index]]
      let room = line.height - frames[index].height
      switch alignment {
      case .top: break
      case .center: frames[index].origin.y = line.top + room / 2
      case .bottom: frames[index].origin.y = line.top + room
      }
    }
    if trailingLast, width.isFinite, let last = frames.indices.last, last > 0, lineOf[last] == 0 {
      frames[last].origin.x = width - frames[last].width
    }
    return (CGSize(width: widest, height: y + rowHeight), frames)
  }
}
