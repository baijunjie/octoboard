#if os(iOS)
  import UIKit

  /// A viewport-sized mask, even when a nested text view is as wide as an entire source line.
  /// UIKit offsets and insets describe physical edges, including in a right-to-left interface.
  @MainActor final class NativeScrollEdgeFade {
    private struct Appearance: Equatable {
      let size: CGSize
      let edges: UIRectEdge
      let indicatorSide: UIRectEdge
      let bottomIndicator: Bool
    }

    private var appearance: Appearance?
    private let mask = CALayer()
    private let horizontal = CAGradientLayer()
    private let vertical = CAGradientLayer()
    private let side = CALayer()
    private let bottom = CALayer()
    private var handles: [CALayer] = []

    init() {
      horizontal.startPoint = CGPoint(x: 0, y: 0.5)
      horizontal.endPoint = CGPoint(x: 1, y: 0.5)
      horizontal.mask = vertical
      mask.addSublayer(horizontal)
      for strip in [side, bottom] {
        strip.backgroundColor = UIColor.black.cgColor
        mask.addSublayer(strip)
      }
    }

    static func replaceNativeEffects(in scroll: UIScrollView) {
      if #available(iOS 26, *) {
        scroll.topEdgeEffect.isHidden = true
        scroll.bottomEdgeEffect.isHidden = true
        scroll.leftEdgeEffect.isHidden = true
        scroll.rightEdgeEffect.isHidden = true
      }
    }

    func update(
      _ view: UIScrollView, horizontal x: UIScrollView? = nil, vertical y: UIScrollView? = nil,
      protecting rects: [CGRect] = []
    ) {
      let bounds = view.bounds
      guard view.layer.mask == nil || view.layer.mask === mask else { return }
      guard bounds.width > 0, bounds.height > 0 else {
        clear(view)
        return
      }
      var left = false
      var right = false
      var top = false
      var lower = false
      if let x {
        let inset = x.adjustedContentInset
        (left, right) = ScrollEdgeFade.ends(
          offset: x.bounds.minX, content: x.contentSize.width, viewport: x.bounds.width,
          startInset: inset.left, endInset: inset.right)
      }
      if let y {
        let inset = y.adjustedContentInset
        (top, lower) = ScrollEdgeFade.ends(
          offset: y.bounds.minY, content: y.contentSize.height, viewport: y.bounds.height,
          startInset: inset.top, endInset: inset.bottom)
      }
      let length = ScrollEdgeFade.length
      for rect in rects where rect.intersects(bounds) {
        if rect.minX < bounds.minX + length { left = false }
        if rect.maxX > bounds.maxX - length { right = false }
        if rect.minY < bounds.minY + length { top = false }
        if rect.maxY > bounds.maxY - length { lower = false }
      }
      guard left || right || top || lower else {
        clear(view)
        return
      }
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      defer { CATransaction.commit() }
      mask.frame = bounds
      if view.layer.mask !== mask { view.layer.mask = mask }

      // During a pan only the mask origin moves until an edge is reached.
      var edges: UIRectEdge = []
      if left { edges.insert(.left) }
      if right { edges.insert(.right) }
      if top { edges.insert(.top) }
      if lower { edges.insert(.bottom) }
      let rtl = y?.effectiveUserInterfaceLayoutDirection == .rightToLeft
      let hasSide = y?.showsVerticalScrollIndicator == true && (top || lower)
      let next = Appearance(
        size: bounds.size, edges: edges, indicatorSide: hasSide ? (rtl ? .left : .right) : [],
        bottomIndicator: x?.showsHorizontalScrollIndicator == true && (left || right))
      guard appearance != next else { return }
      appearance = next
      horizontal.frame = mask.bounds
      vertical.frame = horizontal.bounds
      configure(horizontal, size: bounds.width, start: left, end: right)
      configure(vertical, size: bounds.height, start: top, end: lower)

      // Keep the system indicators visible without looking up their private views.
      side.isHidden = !hasSide
      side.frame = CGRect(x: rtl ? 0 : bounds.width - 6, y: 0, width: 6, height: bounds.height)
      bottom.isHidden = !next.bottomIndicator
      bottom.frame = CGRect(x: 0, y: bounds.height - 6, width: bounds.width, height: 6)
    }

    func updateEditor(_ input: UITextView) {
      // A placeholder or the empty insertion line can be taller than the proposed height.
      guard input.isScrollEnabled, input.hasText else {
        clear(input)
        return
      }
      update(input, vertical: input)
      guard input.layer.mask === mask else { return }

      // Protect only the insertion point and handles. Hiding the whole band for a caret
      // near the edge would lose the overflow cue while typing or dragging a selection.
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      defer { CATransaction.commit() }
      for handle in handles { handle.isHidden = true }
      guard input.isFirstResponder, let range = input.selectedTextRange else { return }
      let margin: CGFloat = range.isEmpty ? 1 : 10
      let positions = range.isEmpty ? [range.end] : [range.start, range.end]
      for (index, position) in positions.enumerated() {
        let rect = input.caretRect(for: position).insetBy(dx: -margin, dy: -margin)
        guard rect.intersects(input.bounds) else { continue }
        while handles.count <= index {
          let handle = CALayer()
          handle.backgroundColor = UIColor.black.cgColor
          handle.isHidden = true
          mask.addSublayer(handle)
          handles.append(handle)
        }
        handles[index].frame = rect.offsetBy(dx: -input.bounds.minX, dy: -input.bounds.minY)
        handles[index].isHidden = false
      }
    }

    func clear(_ view: UIScrollView) {
      if view.layer.mask === mask { view.layer.mask = nil }
    }

    private func configure(_ gradient: CAGradientLayer, size: CGFloat, start: Bool, end: Bool) {
      let fraction = min(0.5, ScrollEdgeFade.length / size)
      let opaque = UIColor.black.cgColor
      let clear = UIColor.clear.cgColor
      gradient.colors = [start ? clear : opaque, opaque, opaque, end ? clear : opaque]
      gradient.locations = [0, NSNumber(value: Double(fraction)), NSNumber(value: Double(1 - fraction)), 1]
    }

  }

  class FadingTextView: UITextView {
    private let fade = NativeScrollEdgeFade()

    override func layoutSubviews() {
      super.layoutSubviews()
      fade.updateEditor(self)
    }
  }
#endif
