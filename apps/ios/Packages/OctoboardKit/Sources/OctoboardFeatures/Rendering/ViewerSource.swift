#if os(iOS)
  import SwiftUI

  /// Configure only the enclosing code viewport. Long lines still scroll to both ends.
  struct CodeScrollBoundary: UIViewRepresentable {
    final class Marker: UIView {
      override func didMoveToWindow() {
        super.didMoveToWindow()
        var parent = superview
        while let view = parent {
          if let scroll = view as? UIScrollView {
            scroll.bouncesHorizontally = false
            return
          }
          parent = view.superview
        }
      }
    }

    func makeUIView(context: Context) -> Marker { Marker() }
    func updateUIView(_ view: Marker, context: Context) {}
  }

  /// One native selection spans the source, including page boundaries. Line numbers are drawn outside the text
  /// storage so neither Copy nor Quote includes them. Only visible pages ask for syntax colours.
  struct ViewerSource: UIViewRepresentable {
    let lines: CodeLines
    let code: CodeView
    let selection: ViewerSelection
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .footnote) private var size = 13.0

    func makeUIView(context: Context) -> SourceScroller {
      let scroller = SourceScroller()
      let view = scroller.source
      scroller.bouncesHorizontally = false
      view.bouncesHorizontally = false
      NativeScrollEdgeFade.replaceNativeEffects(in: scroller)
      NativeScrollEdgeFade.replaceNativeEffects(in: view)
      scroller.addSubview(view)
      view.isEditable = false
      view.backgroundColor = .clear
      view.semanticContentAttribute = .forceLeftToRight
      view.textContainer.lineFragmentPadding = 0
      view.delegate = view
      return scroller
    }

    func updateUIView(_ scroller: SourceScroller, context: Context) {
      let view = scroller.source
      view.selection = selection
      view.update(lines, language: code.language, dark: scheme == .dark, size: size, wrap: code.wrap)
      view.mark(code.highlights, current: code.currentHighlight)
    }
  }

  /// UITextView clips its text canvas to its own width. Give it that of the widest line seen so far
  /// and let this outer scroll view handle horizontal movement. The text view scrolls vertically.
  final class SourceScroller: UIScrollView {
    private let fade = NativeScrollEdgeFade()
    let source = SourceTextView(frame: .zero, textContainer: nil)
    var lineWidth: CGFloat = 0 {
      didSet { if lineWidth != oldValue { setNeedsLayout() } }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      let size = CGSize(width: max(bounds.width, lineWidth), height: bounds.height)
      if contentSize != size { contentSize = size }
      if source.frame.size != size { source.frame = CGRect(origin: .zero, size: size) }
      updateFade()
    }

    func updateFade() {
      // Resolving both selection endpoints in a long file can force layout of unvisited pages.
      if source.selectedRange.length > 0 {
        fade.clear(self)
      } else {
        fade.update(self, horizontal: self, vertical: source)
      }
    }

    func reveal(_ match: CGRect) {
      layoutIfNeeded()
      let x = max(0, min(match.midX - bounds.width / 2, contentSize.width - bounds.width))
      setContentOffset(CGPoint(x: x, y: 0), animated: false)
    }
  }

  final class SourceTextView: UITextView, UITextViewDelegate {
    var selection: ViewerSelection?
    private var lines = CodeLines("")
    private var language: CodeLanguage?
    private var dark = false
    private var wrap: Bool?
    private var scroller: SourceScroller? { superview as? SourceScroller }

    private func includeWidth(_ width: CGFloat) {
      guard wrap == false, let scroller, width > scroller.lineWidth else { return }
      scroller.lineWidth = ceil(width)
    }

    private var painted: Set<Int> = []
    private var painting: Task<Void, Never>?
    private var matches: [Range<String.Index>] = []
    private var current: Int?
    private var scrollTarget: NSRange?
    private let gutter = SourceGutter()

    func textViewDidChangeSelection(_ textView: UITextView) {
      scroller?.updateFade()
    }

    func textView(
      _ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]
    ) -> UIMenu? {
      selection?.menu(for: self, range: range, suggested: suggestedActions)
    }

    func update(_ source: CodeLines, language: CodeLanguage?, dark: Bool, size: CGFloat, wrap: Bool) {
      if gutter.superview == nil {
        gutter.isUserInteractionEnabled = false
        gutter.isOpaque = false
        addSubview(gutter)
      }
      if self.wrap != wrap || textContainer.widthTracksTextView != wrap {
        scroller?.lineWidth = 0
        self.wrap = wrap
        textContainer.widthTracksTextView = wrap
        if !wrap {
          textContainer.size = CGSize(width: 10_000_000, height: CGFloat.greatestFiniteMagnitude)
        }
        setNeedsLayout()
      }
      guard lines.text != source.text || self.language != language || self.dark != dark || font?.pointSize != size
      else { return }
      painting?.cancel()
      painting = nil
      painted.removeAll()
      matches = []
      current = nil
      scroller?.lineWidth = 0
      lines = source
      self.language = language
      self.dark = dark
      let face = UIFont.monospacedSystemFont(ofSize: size, weight: .regular)
      let digits = String(max(1, lines.count)).count
      let width = ceil(("8" as NSString).size(withAttributes: [.font: face]).width * CGFloat(digits))
      textContainerInset = UIEdgeInsets(top: 8, left: width + 20, bottom: 8, right: 10)
      // For a single page, lay out the whole document before UIKit sizes its text canvas.
      layoutManager.allowsNonContiguousLayout = source.count > CodeView.pageSize || source.text.utf8.count >= 100_000
      attributedText = NSAttributedString(
        string: source.text, attributes: [.font: face, .foregroundColor: UIColor.label])
      gutter.face = face
      setNeedsLayout()
    }

    func mark(_ ranges: [Range<String.Index>], current index: Int?) {
      guard ranges != matches || index != current else { return }
      textStorage.beginEditing()
      if ranges != matches {
        textStorage.removeAttribute(.backgroundColor, range: NSRange(location: 0, length: textStorage.length))
        matches = ranges
        for match in matches.indices { highlight(match, active: false) }
      } else if let current, matches.indices.contains(current) {
        highlight(current, active: false)
      }
      current = index
      scrollTarget = nil
      if let index, matches.indices.contains(index) {
        highlight(index, active: true)
        scrollTarget = NSRange(matches[index], in: lines.text)
      }
      textStorage.endEditing()
      setNeedsLayout()
    }

    private func highlight(_ index: Int, active: Bool) {
      let color = active ? UIColor.systemOrange.withAlphaComponent(0.6) : UIColor.systemYellow.withAlphaComponent(0.4)
      textStorage.addAttribute(.backgroundColor, value: color, range: NSRange(matches[index], in: lines.text))
    }

    override func layoutSubviews() {
      // UIKit resets the container width when the safe area or the text insets change.
      if wrap == false, textContainer.size.width < 10_000_000 {
        textContainer.widthTracksTextView = false
        textContainer.size = CGSize(width: 10_000_000, height: CGFloat.greatestFiniteMagnitude)
      }
      super.layoutSubviews()
      scroller?.updateFade()
      guard bounds.width > 0, bounds.height > 0, lines.count > 0 else { return }
      if let target = scrollTarget {
        scrollTarget = nil
        // UIKit restores the old offset at the end of its layout pass. Ask the text view to lay out the
        // matching paragraph first, even for a jump to a page which has never been on screen.
        DispatchQueue.main.async { [weak self] in
          guard let self, let current, matches.indices.contains(current),
            NSRange(matches[current], in: lines.text) == target
          else { return }
          UIView.performWithoutAnimation { self.scrollRangeToVisible(target) }
          layoutManager.ensureLayout(forCharacterRange: target)
          let glyphs = layoutManager.glyphRange(forCharacterRange: target, actualCharacterRange: nil)
          let match = layoutManager.boundingRect(forGlyphRange: glyphs, in: textContainer)
            .offsetBy(dx: textContainerInset.left, dy: textContainerInset.top)
          includeWidth(match.maxX + textContainerInset.right)
          var visible = match
          visible.size.height = max(
            match.height, bounds.height - adjustedContentInset.top - adjustedContentInset.bottom)
          visible.origin.y = max(0, match.midY - visible.height / 2)
          scroller?.reveal(match)
          let y = max(0, min(visible.minY, contentSize.height - bounds.height))
          setContentOffset(CGPoint(x: 0, y: y), animated: false)
        }
      }
      let rect = bounds.offsetBy(dx: -textContainerInset.left, dy: -textContainerInset.top)
      let glyphs = layoutManager.glyphRange(forBoundingRect: rect, in: textContainer)
      var labels: [(Int, CGFloat)] = []
      var pages = Set<Int>()
      var widest: CGFloat = 0
      layoutManager.enumerateLineFragments(forGlyphRange: glyphs) { [self] _, used, _, range, _ in
        widest = max(widest, used.maxX)
        let offset = layoutManager.characterIndexForGlyph(at: range.location)
        let position = String.Index(utf16Offset: offset, in: lines.text)
        let index = lines.lineIndex(containing: position)
        pages.insert(index / CodeView.pageSize)
        if position == lines.ranges[index].lowerBound {
          labels.append((index + 1, used.minY - rect.minY))
        }
      }
      includeWidth(widest + textContainerInset.left + textContainerInset.right)
      gutter.frame = CGRect(x: 10, y: bounds.minY, width: textContainerInset.left - 20, height: bounds.height)
      gutter.labels = labels
      gutter.setNeedsDisplay()
      if painting == nil, let page = pages.subtracting(painted).min() { paint(page) }
    }

    private func paint(_ page: Int) {
      guard let language, lines.text.utf8.count <= CodeHighlighter.sizeLimit else { return }
      let start = page * CodeView.pageSize
      let end = min(start + CodeView.pageSize, lines.count)
      let range = lines.ranges[start].lowerBound..<lines.ranges[end - 1].upperBound
      let offset = range.lowerBound.utf16Offset(in: lines.text)
      let block = String(lines.text[range])
      painting = Task { [weak self, dark] in
        let result = await Task.detached(priority: .userInitiated) {
          CodeHighlighter.shared.highlight(block, language: language, dark: dark)
        }.value
        guard !Task.isCancelled, let self else { return }
        textStorage.beginEditing()
        var location = offset
        for run in result.runs {
          let length = String(result[run.range].characters).utf16.count
          if let color = run.foregroundColor {
            textStorage.addAttribute(
              .foregroundColor, value: UIColor(color), range: NSRange(location: location, length: length))
          }
          location += length
        }
        textStorage.endEditing()
        painted.insert(page)
        painting = nil
        setNeedsLayout()
      }
    }
  }

  private final class SourceGutter: UIView {
    var face = UIFont.preferredFont(forTextStyle: .footnote)
    var labels: [(Int, CGFloat)] = []

    override func draw(_ rect: CGRect) {
      let attributes: [NSAttributedString.Key: Any] = [.font: face, .foregroundColor: UIColor.tertiaryLabel]
      for (number, y) in labels {
        let label = String(number) as NSString
        label.draw(
          at: CGPoint(x: bounds.width - label.size(withAttributes: attributes).width, y: y), withAttributes: attributes)
      }
    }
  }
#endif
