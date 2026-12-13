import OctoboardClient
import SwiftUI

#if os(iOS)
  import UIKit

  /// The editor's styling: its text storage styled as `LiveMarkdown.render` reads the text, a paragraph at a time, and
  /// its chips drawn.
  extension ComposerTextView.Coordinator {
    func currentLooks() -> [ChipLook] {
      guard let view, let editor else { return [] }
      var looks: [ChipLook] = []
      view.attributedText.enumerateAttribute(
        .attachment, in: NSRange(location: 0, length: view.attributedText.length)
      ) { value, _, _ in
        if let chip = value as? ChipAttachment {
          looks.append(ChipLook.of(chip.token, in: editor))
        }
      }
      return looks
    }

    /// Styles the text as its Markdown reads, the marks the caret is not at hidden, rewriting only the paragraphs
    /// whose styling changed since it last did; chips are drawn again where `redrawChips` (their looks changed, or
    /// the text size, appearance or tint did), which styles every paragraph afresh. Holds still while an input
    /// method composes, and does nothing for the text and selection it last styled.
    func restyle(redrawChips: Bool) {
      guard let view, let editor, view.markedTextRange == nil, !restyling else { return }
      let text = view.text ?? ""
      let selection = view.isFirstResponder ? view.selectedRange : nil
      if !redrawChips, let last = styledFor, last.text == text, last.selection == selection { return }
      restyling = true
      defer { restyling = false }
      if redrawChips { styled = [] }
      styledFor = (text, selection)
      let storage = view.textStorage
      let font = Self.bodyFont
      let kept = view.selectedRange
      let rendering = LiveMarkdown.render(text, selection: selection)
      self.rendering = rendering
      let paragraphs = Self.paragraphs(of: text as NSString, rendering: rendering)
      storage.beginEditing()
      let changes = Self.changes(of: paragraphs.map(\.styled), from: styled)
      for (paragraph, changed) in zip(paragraphs, changes) where changed {
        restyle(paragraph.range, as: paragraph.styled, in: storage, font: font)
      }
      styled = paragraphs.map(\.styled)
      let tint = view.tintColor ?? .tintColor
      var looks: [ChipLook] = []
      storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, range, _ in
        guard let chip = value as? ChipAttachment else { return }
        let look = ChipLook.of(chip.token, in: editor)
        looks.append(look)
        if redrawChips || chip.image == nil {
          let image = look.image(font: font, tint: tint)
          chip.image = image
          chip.bounds = CGRect(x: 0, y: font.descender - 1, width: image.size.width, height: image.size.height)
          chip.accessibilityLabel = look.accessibility
          storage.edited(.editedAttributes, range: range, changeInLength: 0)
        }
      }
      storage.endEditing()
      shownLooks = looks
      view.selectedRange = kept
      view.typingAttributes = [.font: font, .foregroundColor: UIColor.label]
    }

    /// The text's paragraphs, each with its line break, and what styles each: the rendering's spans and hidden marks
    /// within it, from its start.
    private static func paragraphs(
      of text: NSString, rendering: LiveMarkdown.Rendering
    ) -> [(range: NSRange, styled: ComposerTextView.StyledParagraph)] {
      var ranges: [NSRange] = []
      var start = 0
      while start <= text.length {
        let rest = NSRange(location: start, length: text.length - start)
        let found = text.range(of: "\n", range: rest)
        let end = found.location == NSNotFound ? text.length : NSMaxRange(found)
        ranges.append(NSRange(location: start, length: end - start))
        if found.location == NSNotFound { break }
        start = end
      }
      var spans = Array(repeating: [LiveMarkdown.Span](), count: ranges.count)
      var hidden = Array(repeating: [NSRange](), count: ranges.count)
      func each(_ range: NSRange, _ body: (Int, NSRange) -> Void) {
        var index = paragraph(at: range.location, in: ranges)
        while index < ranges.count, ranges[index].location < NSMaxRange(range) {
          let part = NSIntersectionRange(range, ranges[index])
          if part.length > 0 {
            body(index, NSRange(location: part.location - ranges[index].location, length: part.length))
          }
          index += 1
        }
      }
      for span in rendering.spans {
        each(span.range) { index, part in spans[index].append(LiveMarkdown.Span(part, span.style)) }
      }
      for range in rendering.hidden {
        each(range) { index, part in hidden[index].append(part) }
      }
      return ranges.indices.map { index in
        (
          ranges[index],
          ComposerTextView.StyledParagraph(
            text: text.substring(with: ranges[index]), spans: spans[index], hidden: hidden[index])
        )
      }
    }

    /// The index of the paragraph holding `offset`.
    private static func paragraph(at offset: Int, in ranges: [NSRange]) -> Int {
      var low = 0
      var high = ranges.count - 1
      while low < high {
        let middle = (low + high + 1) / 2
        if ranges[middle].location <= offset { low = middle } else { high = middle - 1 }
      }
      return low
    }

    /// Which of `paragraphs` are styled otherwise than they were: they are matched to those last styled by the run of
    /// paragraphs of the same text at either end, and those between the two runs are all new.
    private static func changes(
      of paragraphs: [ComposerTextView.StyledParagraph], from old: [ComposerTextView.StyledParagraph]
    ) -> [Bool] {
      var prefix = 0
      while prefix < paragraphs.count, prefix < old.count, paragraphs[prefix].text == old[prefix].text { prefix += 1 }
      var suffix = 0
      while suffix < paragraphs.count - prefix, suffix < old.count - prefix,
        paragraphs[paragraphs.count - 1 - suffix].text == old[old.count - 1 - suffix].text
      {
        suffix += 1
      }
      return paragraphs.indices.map { index in
        if index < prefix { return paragraphs[index] != old[index] }
        let fromEnd = paragraphs.count - index
        if fromEnd <= suffix { return paragraphs[index] != old[old.count - fromEnd] }
        return true
      }
    }

    /// Styles one paragraph afresh.
    private func restyle(
      _ range: NSRange, as paragraph: ComposerTextView.StyledParagraph, in storage: NSTextStorage, font: UIFont
    ) {
      guard range.length > 0, NSMaxRange(range) <= storage.length else { return }
      for key in [NSAttributedString.Key.backgroundColor, .strikethroughStyle, .paragraphStyle, .underlineStyle] {
        storage.removeAttribute(key, range: range)
      }
      storage.addAttributes([.font: font, .foregroundColor: UIColor.label], range: range)
      for span in paragraph.spans {
        apply(
          LiveMarkdown.Span(
            NSRange(location: range.location + span.range.location, length: span.range.length), span.style),
          to: storage, font: font)
      }
      for hidden in paragraph.hidden {
        storage.addAttributes(
          [.font: font.withSize(0.01), .foregroundColor: UIColor.clear],
          range: NSRange(location: range.location + hidden.location, length: hidden.length))
      }
    }

    private func apply(_ span: LiveMarkdown.Span, to storage: NSTextStorage, font: UIFont) {
      let range = span.range
      guard NSMaxRange(range) <= storage.length else { return }
      func traits(_ traits: UIFontDescriptor.SymbolicTraits, size: CGFloat? = nil) {
        storage.enumerateAttribute(.font, in: range) { value, part, _ in
          let current = (value as? UIFont) ?? font
          guard current.pointSize > 1 else { return }
          let descriptor =
            current.fontDescriptor.withSymbolicTraits(current.fontDescriptor.symbolicTraits.union(traits))
            ?? current.fontDescriptor
          storage.addAttribute(
            .font, value: UIFont(descriptor: descriptor, size: size ?? current.pointSize), range: part)
        }
      }
      switch span.style {
      case .heading(let level):
        let scale: [CGFloat] = [1.5, 1.3, 1.15, 1.05, 1, 1]
        traits(.traitBold, size: font.pointSize * scale[min(max(level, 1), 6) - 1])
      case .strong:
        traits(.traitBold)
      case .emphasis:
        traits(.traitItalic)
      case .strike:
        storage.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: range)
      case .code, .codeBlock:
        storage.addAttributes(
          [
            .font: UIFont.monospacedSystemFont(ofSize: font.pointSize * 0.92, weight: .regular),
            .backgroundColor: UIColor.secondarySystemFill,
          ], range: range)
      case .quote(let depth):
        storage.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: range)
        // Two spaces' width a level, as a nested list item's step, so it grows with the text size.
        let indent = CGFloat(2 * depth) * (" " as NSString).size(withAttributes: [.font: font]).width
        let style = paragraphStyle(at: range, in: storage)
        style.firstLineHeadIndent += indent
        style.headIndent += indent
        storage.addAttribute(.paragraphStyle, value: style, range: range)
      case .link:
        storage.addAttributes(
          [.foregroundColor: UIColor.link, .underlineStyle: NSUnderlineStyle.single.rawValue], range: range)
      case .listMark, .task:
        storage.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: range)
      case .rule:
        storage.addAttribute(.foregroundColor, value: UIColor.tertiaryLabel, range: range)
      case .listItem(let depth):
        guard depth > 0 else { break }
        // The desktop's 20px a level at its body size, as 20pt at the default body size, growing with the text size.
        let step = font.pointSize * 20 / 17
        let style = paragraphStyle(at: range, in: storage)
        style.firstLineHeadIndent += CGFloat(depth) * step
        style.headIndent += CGFloat(depth) * step
        storage.addAttribute(.paragraphStyle, value: style, range: range)
      }
    }

    /// The paragraph style `range` starts with, to add to: a quote's indentation adds to its list item's.
    private func paragraphStyle(at range: NSRange, in storage: NSTextStorage) -> NSMutableParagraphStyle {
      let current =
        range.length > 0 ? storage.attribute(.paragraphStyle, at: range.location, effectiveRange: nil) : nil
      return ((current as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle) ?? NSMutableParagraphStyle()
    }
  }
#endif
