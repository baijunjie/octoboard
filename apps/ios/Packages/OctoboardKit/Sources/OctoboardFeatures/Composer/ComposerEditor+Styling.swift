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
      let paragraphs = Self.paragraphs(
        of: text as NSString, rendering: rendering,
        rtl: view.effectiveUserInterfaceLayoutDirection == .rightToLeft)
      view.markdown.paragraphs = Dictionary(
        uniqueKeysWithValues: paragraphs.compactMap {
          $0.styled.decoration.draws ? ($0.range.location, $0.styled.decoration) : nil
        })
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
    /// within it, from its start. `rtl` is the direction of one with no letter to tell its own.
    private static func paragraphs(
      of text: NSString, rendering: LiveMarkdown.Rendering, rtl: Bool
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
      var syntax = Array(repeating: [NSRange](), count: ranges.count)
      var mono = syntax
      var decorations = Array(repeating: ComposerDecoration(), count: ranges.count)
      for range in rendering.syntax { each(range) { syntax[$0].append($1) } }
      for range in rendering.monospaced { each(range) { mono[$0].append($1) } }
      for range in rendering.hidden { each(range) { hidden[$0].append($1) } }
      for span in rendering.spans {
        each(span.range) { index, part in
          spans[index].append(LiveMarkdown.Span(part, span.style))
          switch span.style {
          case .quote(let depth): decorations[index].depth = depth
          case .listItem(let depth):
            decorations[index].nesting = depth
            decorations[index].around = rendering.numbersAround[span.range.location] ?? []
          case .heading:
            // With no text yet, its hidden marks alone give no baseline to stand on.
            decorations[index].heading = !hidden[index].contains { NSUnionRange($0, part) == $0 }
          case .rule: decorations[index].rule = true
          case .code: decorations[index].inline.append(part)
          case .listMark:
            let mark = text.substring(with: span.range)
            decorations[index].markers.append(
              .init(
                kind: .text(mark.count == 1 ? "•" : mark), longest: rendering.longestNumbers[span.range.location]))
            hidden[index].append(NSRange(location: part.location, length: part.length + 1))
          case .task(let done):
            let last = decorations[index].markers.count - 1
            if last >= 0 { decorations[index].markers[last].kind = .task(done) }
            hidden[index].append(NSRange(location: part.location, length: part.length + 1))
          default: break
          }
        }
        if span.style == .codeBlock {
          let first = paragraph(at: span.range.location, in: ranges)
          let last = paragraph(at: NSMaxRange(span.range), in: ranges)
          let visible = (first...last).filter { !rendering.collapsedLines.contains(ranges[$0].location) }
          for index in visible {
            decorations[index].block = true
            decorations[index].first = index == visible.first
            decorations[index].last = index == visible.last
          }
        }
      }
      return ranges.indices.map { index in
        decorations[index].rtl =
          !decorations[index].block
          && LiveMarkdown.isRightToLeft(text.substring(with: ranges[index])) ?? rtl
        decorations[index].collapsed =
          rendering.collapsedLines.contains(ranges[index].location)
          && text.range(of: "\u{FFFC}", range: ranges[index]).location == NSNotFound
        return (
          ranges[index],
          ComposerTextView.StyledParagraph(
            text: text.substring(with: ranges[index]), spans: spans[index], hidden: hidden[index],
            syntax: syntax[index], monospaced: mono[index], decoration: decorations[index])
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
      let decoration = paragraph.decoration
      let scale = font.pointSize / 17
      let style = NSMutableParagraphStyle()
      style.headIndent = decoration.indent * scale
      style.firstLineHeadIndent = decoration.firstIndent * scale
      // Left natural, the text is aligned by its own letters but indented by the interface's direction.
      if decoration.draws { style.baseWritingDirection = decoration.rtl ? .rightToLeft : .leftToRight }
      if decoration.block {
        style.tailIndent = -8 * scale
      }
      // Keep a full line even when all its glyphs are hidden (a blank quote, task or rule).
      style.minimumLineHeight = max(font.lineHeight, 22 * scale)
      if decoration.collapsed {
        style.minimumLineHeight = 0
        style.maximumLineHeight = 0.1
      }
      for key in [NSAttributedString.Key.backgroundColor, .strikethroughStyle, .underlineStyle, .kern, .obliqueness] {
        storage.removeAttribute(key, range: range)
      }
      let quoted = decoration.depth > 0
      storage.addAttributes(
        [
          .font: font, .foregroundColor: UIColor.label,
          .paragraphStyle: style,
        ], range: range)
      func absolute(_ part: NSRange) -> NSRange {
        NSRange(location: range.location + part.location, length: part.length)
      }
      for part in paragraph.syntax {
        storage.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: absolute(part))
      }
      for part in paragraph.monospaced {
        storage.addAttribute(
          .font, value: UIFont.monospacedSystemFont(ofSize: font.pointSize * 0.95, weight: .regular),
          range: absolute(part))
      }
      for span in paragraph.spans {
        apply(LiveMarkdown.Span(absolute(span.range), span.style), to: storage, font: font)
      }
      if quoted { storage.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: range) }
      for hidden in paragraph.hidden {
        let part = absolute(hidden)
        storage.addAttributes([.font: font.withSize(0.01), .foregroundColor: UIColor.clear], range: part)
        storage.removeAttribute(.underlineStyle, range: part)
        storage.removeAttribute(.strikethroughStyle, range: part)
      }
      // The hidden backticks provide room for the tint without adding spaces to the source.
      for code in decoration.inline {
        for edge in [code.location, NSMaxRange(code) - 1]
        where paragraph.hidden.contains(where: { NSLocationInRange(edge, $0) }) {
          storage.addAttribute(.kern, value: 6 * scale, range: NSRange(location: range.location + edge, length: 1))
        }
      }
      if decoration.collapsed {
        storage.addAttributes([.font: font.withSize(0.01), .foregroundColor: UIColor.clear], range: range)
      }
      storage.enumerateAttribute(.attachment, in: range) { value, part, _ in
        guard value is ChipAttachment else { return }
        storage.addAttribute(.font, value: font, range: part)
        storage.removeAttribute(.underlineStyle, range: part)
        storage.removeAttribute(.strikethroughStyle, range: part)
      }
    }

    private func apply(_ span: LiveMarkdown.Span, to storage: NSTextStorage, font: UIFont) {
      let range = span.range
      switch span.style {
      case .heading(let level):
        let scale: [CGFloat] = [1.5, 1.3, 1.15, 1, 1, 1]
        let size = font.pointSize * scale[min(max(level, 1), 6) - 1]
        storage.addAttribute(.font, value: UIFont.systemFont(ofSize: size, weight: .semibold), range: range)
      case .strong, .emphasis, .code, .codeBlock:
        storage.enumerateAttribute(.font, in: range) { value, part, _ in
          let current = (value as? UIFont) ?? font
          let traits = current.fontDescriptor.symbolicTraits
          let italic = traits.contains(.traitItalic) || span.style == .emphasis
          let face: UIFont
          if span.style == .code || span.style == .codeBlock {
            let attributes = current.fontDescriptor.object(forKey: .traits) as? [UIFontDescriptor.TraitKey: Any]
            let weight = UIFont.Weight(rawValue: attributes?[.weight] as? CGFloat ?? UIFont.Weight.regular.rawValue)
            face = .monospacedSystemFont(ofSize: current.pointSize * 0.95, weight: weight)
          } else if span.style == .strong {
            face = .systemFont(ofSize: current.pointSize, weight: .semibold)
          } else {
            face = current
          }
          if italic,
            let descriptor = face.fontDescriptor.withSymbolicTraits(
              face.fontDescriptor.symbolicTraits.union(.traitItalic))
          {
            storage.addAttribute(.font, value: UIFont(descriptor: descriptor, size: face.pointSize), range: part)
          } else {
            storage.addAttribute(.font, value: face, range: part)
            if italic { storage.addAttribute(.obliqueness, value: 0.2, range: part) }
          }
        }
      case .strike:
        storage.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: range)
      case .link:
        storage.addAttributes(
          [.foregroundColor: UIColor.link, .underlineStyle: NSUnderlineStyle.single.rawValue], range: range)
      case .quote, .listMark, .task, .rule, .listItem:
        break
      }
    }
  }
#endif
