import SwiftUI

enum ScrollEdgeFade {
  static let length: CGFloat = 24

  /// Offsets start at the negative inset. Test the available travel independently of the offset
  /// so bouncing a short view cannot make either edge appear to hide content.
  static func ends(
    offset: CGFloat, content: CGFloat, viewport: CGFloat, startInset: CGFloat, endInset: CGFloat
  ) -> (start: Bool, end: Bool) {
    let tolerance: CGFloat = 0.5
    let travel = content + startInset + endInset - viewport
    guard viewport > 0, content > 0, travel > tolerance else { return (false, false) }
    let position = offset + startInset
    return (position > tolerance, travel - position > tolerance)
  }

  static func edges(_ geometry: ScrollGeometry, axes: Axis.Set, direction: LayoutDirection = .leftToRight) -> Edge.Set {
    let insets = geometry.contentInsets
    var result: Edge.Set = []
    if axes.contains(.horizontal) {
      // SwiftUI already excludes margins from the container width. Its logical x starts at
      // the positive trailing inset in RTL and the negative leading inset in LTR.
      let origin = direction == .rightToLeft ? insets.trailing : -insets.leading
      let x = ends(
        offset: geometry.contentOffset.x - origin, content: geometry.contentSize.width,
        viewport: geometry.containerSize.width, startInset: 0, endInset: 0)
      if x.start { result.insert(.leading) }
      if x.end { result.insert(.trailing) }
    }
    if axes.contains(.vertical) {
      let y = ends(
        offset: geometry.contentOffset.y, content: geometry.contentSize.height,
        viewport: geometry.containerSize.height, startInset: insets.top, endInset: insets.bottom)
      if y.start { result.insert(.top) }
      if y.end { result.insert(.bottom) }
    }
    return result
  }
}

extension View {
  func scrollEdgeFade(
    _ axes: Axis.Set = .vertical, excluding: Edge.Set = [], showsIndicators: Bool = true
  ) -> some View {
    modifier(ScrollEdgeFadeModifier(axes: axes, excluding: excluding, showsIndicators: showsIndicators))
  }
}

private struct ScrollEdgeFadeModifier: ViewModifier {
  let axes: Axis.Set
  let excluding: Edge.Set
  let showsIndicators: Bool
  @Environment(\.layoutDirection) private var direction
  @Environment(\.inPopover) private var inPopover
  @State private var overflow: Edge.Set = []

  func body(content: Content) -> some View {
    content
      .onScrollGeometryChange(for: Edge.Set.self) { geometry in
        ScrollEdgeFade.edges(geometry, axes: axes, direction: direction)
      } action: { _, edges in
        overflow = edges
      }
      .mask {
        GeometryReader { proxy in
          ScrollEdgeFadeMask(edges: overflow.subtracting(excluding).subtracting(nativeEdges(proxy.safeAreaInsets)))
            // The system draws its indicators inside the scroll view's bounds.
            .overlay(alignment: .trailing) {
              if showsIndicators && !overflow.isDisjoint(with: .vertical) {
                Color.black.frame(width: 6)
              }
            }
            .overlay(alignment: .bottom) {
              if showsIndicators && !overflow.isDisjoint(with: .horizontal) {
                Color.black.frame(height: 6)
              }
            }
            .transaction { $0.animation = nil }
            // List and Form draw their backgrounds and large titles beyond the safe area.
            // Extend only the mask so the outer reader still sees the system bars. In a popover it stops at the safe
            // area, which keeps the content out of the arrow.
            .ignoresSafeArea(.container, edges: inPopover ? [] : .all)
        }
      }
  }

  // Keep the system transition where content runs under a bar. Ordinary scroll content margins
  // also contribute to ScrollGeometry.contentInsets, but do not create a safe area. A popover's arrow does, with no
  // transition of the system's.
  private func nativeEdges(_ insets: EdgeInsets) -> Edge.Set {
    var edges: Edge.Set = []
    if inPopover { return edges }
    if #available(iOS 26, macOS 26, *) {
      if insets.top > 0 { edges.insert(.top) }
      if insets.bottom > 0 { edges.insert(.bottom) }
    }
    return edges
  }
}

struct ScrollEdgeFadeMask: View {
  let edges: Edge.Set
  @Environment(\.layoutDirection) private var direction

  var body: some View {
    GeometryReader { proxy in
      if edges.isEmpty {
        Color.black
      } else if edges.isDisjoint(with: .horizontal) {
        ramp(proxy.size.height, horizontal: false)
      } else if edges.isDisjoint(with: .vertical) {
        ramp(proxy.size.width, horizontal: true)
      } else {
        ramp(proxy.size.width, horizontal: true)
          .mask { ramp(proxy.size.height, horizontal: false) }
      }
    }
  }

  private func ramp(_ extent: CGFloat, horizontal: Bool) -> LinearGradient {
    let depth = min(0.5, ScrollEdgeFade.length / max(1, extent))
    // Scroll geometry uses logical edges, but a gradient draws its unit points in physical coordinates.
    let reverse = horizontal && direction == .rightToLeft
    return LinearGradient(
      stops: [
        .init(color: edges.contains(horizontal ? .leading : .top) ? .clear : .black, location: 0),
        .init(color: .black, location: depth),
        .init(color: .black, location: 1 - depth),
        .init(color: edges.contains(horizontal ? .trailing : .bottom) ? .clear : .black, location: 1),
      ],
      startPoint: horizontal ? (reverse ? .trailing : .leading) : .top,
      endPoint: horizontal ? (reverse ? .leading : .trailing) : .bottom)
  }
}
