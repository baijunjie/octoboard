#if os(iOS)
  import OctoboardClient
  import UIKit

  /// Geometry shared by paragraph layout and the drawing behind it. All distances are in body-size points.
  struct ComposerDecoration: Equatable {
    struct Marker: Equatable {
      enum Kind: Equatable {
        case text(String)
        case task(Bool)
      }

      var kind: Kind
      /// The longest number of the marker's list, which the slots of all its markers have room for.
      var longest: String?
    }

    /// A marker's slot: the room for its mark, which ends there, and the gap before the item's text.
    private static let slot: CGFloat = 20
    private static let gap: CGFloat = 6

    var depth = 0
    var nesting = 0
    /// The longest numbers of the lists around a nested item, whose wider slots its indent takes in.
    var around: [String] = []
    var markers: [Marker] = []
    /// Whether the line shows a heading's text, larger than its markers.
    var heading = false
    /// Whether the line reads right to left, its indents and marks on the right.
    var rtl = false
    var rule = false
    var block = false
    var first = false
    var last = false
    var collapsed = false
    var inline: [NSRange] = []

    /// Where the line's content starts, past its quotes' rules and its nesting: a code block's background there.
    @MainActor var edge: CGFloat {
      CGFloat(QuoteRules.insets[depth]) + CGFloat(nesting) * Self.slot
        + around.reduce(0) { $0 + Self.widening(for: $1) }
    }
    @MainActor var indent: CGFloat { edge + (block ? 8 : 0) }
    @MainActor var firstIndent: CGFloat { slotEnd(markers.count - 1) }

    /// Where the mark of the marker at `index` ends.
    @MainActor func markerEnd(_ index: Int) -> CGFloat { slotEnd(index) - Self.gap }

    @MainActor private func slotEnd(_ index: Int) -> CGFloat {
      markers.prefix(index + 1).reduce(indent) { $0 + Self.slot + ($1.longest.map(Self.widening) ?? 0) }
    }

    /// How much wider than a plain slot a list's slots are for its longest number to fit. The text view clips at the
    /// edge of the field, so a number has no room to reach out of its slot's start.
    @MainActor static func widening(for number: String) -> CGFloat {
      let face = UIFont.monospacedDigitSystemFont(ofSize: 17, weight: .regular)
      return max(0, ceil((number as NSString).size(withAttributes: [.font: face]).width) - (slot - gap))
    }

    var draws: Bool { !collapsed && (depth > 0 || rule || block || !markers.isEmpty || !inline.isEmpty) }
  }

  /// A viewport-sized, non-interactive backing for the editor. Read TextKit's laid-out paragraphs so a wrapped
  /// quote gets one continuous rule, including the height of chips, without inserting anything in the draft.
  final class ComposerMarkdownBackground: UIView {
    var paragraphs: [Int: ComposerDecoration] = [:] {
      didSet { setNeedsDisplay() }
    }

    init() {
      super.init(frame: .zero)
      isOpaque = false
      isUserInteractionEnabled = false
      accessibilityElementsHidden = true
    }

    required init?(coder: NSCoder) { nil }

    override func draw(_ rect: CGRect) {
      guard let view = superview as? UITextView, let layout = view.textLayoutManager,
        let context = UIGraphicsGetCurrentContext(), !paragraphs.isEmpty
      else { return }
      context.translateBy(x: -view.bounds.minX, y: -view.bounds.minY)
      let font = UIFont.preferredFont(forTextStyle: .body)
      let scale = font.pointSize / 17
      let start = layout.textViewportLayoutController.viewportRange?.location ?? layout.documentRange.location
      layout.enumerateTextLayoutFragments(from: start) { fragment in
        let frame = fragment.layoutFragmentFrame
        if frame.minY > view.bounds.maxY { return false }
        let location = fragment.rangeInElement.location
        let offset = layout.offset(from: layout.documentRange.location, to: location)
        guard let style = self.paragraphs[offset], let first = fragment.textLineFragments.first else { return true }
        let rtl = style.rtl
        let width = view.bounds.width
        if style.block {
          let left = style.edge * scale
          let top = style.first ? 4 * scale : 0
          let bottom = style.last ? 4 * scale : 0
          let box = CGRect(
            x: left, y: frame.minY + top, width: max(0, width - left),
            height: max(0, frame.height - top - bottom))
          var corners: UIRectCorner = []
          if style.first { corners.formUnion([.topLeft, .topRight]) }
          if style.last { corners.formUnion([.bottomLeft, .bottomRight]) }
          UIColor.secondarySystemFill.setFill()
          UIBezierPath(roundedRect: box, byRoundingCorners: corners, cornerRadii: CGSize(width: 6, height: 6)).fill()
        }
        UIColor.opaqueSeparator.setFill()
        for level in 0..<style.depth {
          let x = CGFloat(QuoteRules.insets[level]) * scale
          let rule = CGFloat(QuoteRules.ruleWidth) * scale
          UIRectFill(CGRect(x: rtl ? width - x - rule : x, y: frame.minY, width: rule, height: frame.height))
        }
        let middle = frame.minY + first.typographicBounds.midY
        // Smaller than a heading's text, a number or a bullet stands on its baseline.
        let baseline =
          style.heading ? frame.minY + first.typographicBounds.minY + first.glyphOrigin.y : nil
        if style.rule {
          let indent = style.firstIndent * scale
          UIRectFill(CGRect(x: rtl ? 0 : indent, y: middle.rounded(), width: max(0, width - indent), height: 1))
        }
        for (index, marker) in style.markers.enumerated() {
          let edge = style.markerEnd(index) * scale
          self.draw(
            marker.kind, edge: rtl ? width - edge : edge, rtl: rtl, middle: middle, baseline: baseline, font: font,
            tint: view.tintColor)
        }
        for code in style.inline {
          guard let from = layout.location(location, offsetBy: code.location),
            let to = layout.location(from, offsetBy: code.length), let range = NSTextRange(location: from, end: to)
          else { continue }
          layout.enumerateTextSegments(in: range, type: .standard, options: [.rangeNotRequired]) { _, box, _, _ in
            let height = min(box.height, font.lineHeight + 2 * scale)
            let tint = CGRect(
              x: box.minX - scale, y: box.midY - height / 2, width: box.width + 2 * scale, height: height)
            UIColor.secondarySystemFill.setFill()
            UIBezierPath(roundedRect: tint, cornerRadius: 4 * scale).fill()
            return true
          }
        }
        return true
      }
    }

    private func draw(
      _ marker: ComposerDecoration.Marker.Kind, edge: CGFloat, rtl: Bool, middle: CGFloat, baseline: CGFloat?,
      font: UIFont, tint: UIColor
    ) {
      let scale = font.pointSize / 17
      switch marker {
      case .text(let text):
        let face = UIFont.monospacedDigitSystemFont(ofSize: font.pointSize, weight: .regular)
        // The number's delimiter is on the side of the item's text.
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .left
        paragraph.baseWritingDirection = rtl ? .rightToLeft : .leftToRight
        let attributes: [NSAttributedString.Key: Any] = [
          .font: face, .foregroundColor: UIColor.secondaryLabel, .paragraphStyle: paragraph,
        ]
        let size = (text as NSString).size(withAttributes: attributes)
        let origin = CGPoint(
          x: rtl ? edge : edge - size.width,
          y: baseline.map { $0 - face.ascender } ?? middle - size.height / 2)
        (text as NSString).draw(
          in: CGRect(origin: origin, size: CGSize(width: ceil(size.width), height: ceil(size.height))),
          withAttributes: attributes)
      case .task(let done):
        let side = 14 * scale
        let box = CGRect(x: rtl ? edge : edge - side, y: middle - 6 * scale, width: side, height: side)
        let symbol = UIImage(systemName: done ? "checkmark.square.fill" : "square")
        symbol?.withTintColor(done ? tint : .secondaryLabel, renderingMode: .alwaysOriginal).draw(in: box)
      }
    }
  }
#endif
