import OctoboardClient
import SwiftUI

/// An agent's text for a place of one line (a label, a heading, a table's cell), with its inline Markdown drawn at the
/// size and line height of the text around it (`TextMarkdown`). Its links are plain text unless `links`, which a place
/// that is itself pressed, or names a control, never passes. A string the system draws or reads by itself (a menu's
/// item, a prompt, an accessibility label) takes `TextMarkdown.withoutMarks` instead.
struct InlineMarkdownText: View {
  var text: String
  var links = false

  init(_ text: String, links: Bool = false) {
    self.text = text
    self.links = links
  }

  var body: some View { Text(TextMarkdown.styled(text, links: links)) }
}

/// An agent's text for a place of several lines (a description, a value), with its line breaks, lists and inline Markdown
/// drawn. A line that wraps in a list starts under the item's text, and a blank line is a small gap. `links` as for
/// `InlineMarkdownText`.
struct TextMarkdownView: View {
  var text: String
  var links = false

  init(_ text: String, links: Bool = false) {
    self.text = text
    self.links = links
  }

  var body: some View { TextMarkdownBlocks(blocks: TextMarkdown.blocks(text), links: links) }
}

/// The description of a question or a field: whole Markdown (`TextMarkdown.description`) at the size of its place and
/// always in the secondary colour, a heading only bolder than the text, so that none of it reads as the name it stands
/// under. A table wider than the place scrolls sideways in it. Links open
/// outside the app, and only an image embedded in the text is drawn. `codeScale`: the size of its code blocks relative to
/// the usual one, for a text smaller than that.
struct DescriptionView: View {
  var text: String
  var codeScale: CGFloat

  init(_ text: String, codeScale: CGFloat = 1) {
    self.text = text
    self.codeScale = codeScale
  }

  var body: some View {
    TextMarkdownBlocks(blocks: TextMarkdown.description(text), links: true, codeScale: codeScale)
      .descriptionLineHeight()
      .foregroundStyle(.secondary)
  }
}

extension View {
  /// The line height of the desktop's descriptions. Before iOS 26 the system's own, which is close to it, stays.
  @ViewBuilder fileprivate func descriptionLineHeight() -> some View {
    if #available(iOS 26, macOS 26, *) { lineHeight(.multiple(factor: 1.375)) } else { self }
  }
}

private struct TextMarkdownBlocks: View {
  var blocks: [TextMarkdown.Block]
  var links: Bool
  var codeScale: CGFloat = 1
  @ScaledMetric(relativeTo: .body) private var gap = 8.0

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
        content(block).padding(.top, index > 0 && block.gap ? gap : 0)
      }
    }
  }

  @ViewBuilder private func content(_ block: TextMarkdown.Block) -> some View {
    switch block {
    case .text(let nodes, _):
      TextMarkdownParagraph(nodes: nodes, links: links)
    case .heading(_, let nodes, _):
      TextMarkdownParagraph(nodes: nodes, links: links).bold()
    case .quote(let blocks, _):
      TextMarkdownBlocks(blocks: blocks, links: links, codeScale: codeScale)
        .padding(.leading, 12)
        .overlay(alignment: .leading) { Capsule().fill(.quaternary).frame(width: 3) }
    case .code(let text, let language, _):
      MarkdownCode(info: language ?? "", text: text, closed: true, fontScale: codeScale)
    case .formula(let source, _):
      // The app draws no formulas: its source stands for it.
      MarkdownCode(info: "", text: source, closed: true, fontScale: codeScale)
    case .table(let rows, let alignment, _):
      DescriptionTable(rows: rows, alignment: alignment, links: links)
    case .rule:
      Divider()
    case .list(let items, let start, _):
      // The last marker is the widest but for a task's box: every item leaves the room of both, so their texts line up.
      let widest = [TextMarkdown.marker(start, items.count - 1)] + Set(items.compactMap(\.box)).sorted()
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(items.enumerated()), id: \.offset) { place, item in
          TextMarkdownItem(
            marker: TextMarkdown.marker(start, place), widest: widest, bulleted: start == nil, blocks: item,
            links: links, codeScale: codeScale
          )
          .padding(.top, place > 0 && item.first?.gap == true ? gap : 0)
        }
      }
    }
  }
}

/// A list's item: its marker beside its first text, which VoiceOver reads as one, and the rest of it under that text.
private struct TextMarkdownItem: View {
  var marker: String
  /// The markers whose room it leaves.
  var widest: [String]
  var bulleted: Bool
  var blocks: [TextMarkdown.Block]
  var links: Bool
  var codeScale: CGFloat
  @ScaledMetric(relativeTo: .body) private var gap = 8.0
  @Environment(\.layoutDirection) private var direction

  var body: some View {
    // A number has no direction of its own: a right-to-left mark puts its dot on the side its text is.
    let written: [TextMarkdown.Inline]? = if case .text(let nodes, _)? = blocks.first { nodes } else { nil }
    // A task's box takes the place of its bullet or number.
    let box = blocks.box
    let first = box == nil ? written : written?.withoutBox
    let marker = box ?? (direction == .rightToLeft ? "\u{200F}" + marker : marker)
    let rest = first == nil ? blocks : Array(blocks.dropFirst())
    VStack(alignment: .leading, spacing: 0) {
      MarkerLayout {
        room.overlay(alignment: .trailing) {
          Text(verbatim: marker).fixedSize().accessibilityHidden(bulleted && box == nil)
        }
        TextMarkdownParagraph(nodes: first ?? [], links: links)
      }
      .monospacedDigit()
      .accessibilityElement(children: .combine)
      if !rest.isEmpty {
        MarkerLayout(onBaseline: false) {
          room.monospacedDigit()
          TextMarkdownBlocks(blocks: rest, links: links, codeScale: codeScale)
        }
        .padding(.top, first != nil && rest[0].gap ? gap : 0)
      }
    }
  }

  private var room: some View {
    ZStack { ForEach(widest, id: \.self) { Text(verbatim: $0).fixedSize() } }.hidden()
  }
}

/// A list's marker with what stands beside it, on one first baseline or at one top. A stack would measure what stands
/// beside it at several widths, and each list inside that again: every level of nesting would multiply the time.
private struct MarkerLayout: Layout {
  private static let spacing: CGFloat = 6

  var onBaseline = true

  /// The size of both in the `width`, and where each stands in it.
  private func measure(_ width: CGFloat?, _ subviews: Subviews) -> (
    size: CGSize, baseline: CGFloat, marker: CGPoint, content: CGPoint, proposal: ProposedViewSize
  ) {
    let marker = subviews[0].dimensions(in: .unspecified)
    let start = marker.width + Self.spacing
    let proposal = ProposedViewSize(width: width.map { max($0 - start, 0) }, height: nil)
    let content = subviews[1].dimensions(in: proposal)
    let baselines = (marker: marker[.firstTextBaseline], content: content[.firstTextBaseline])
    let baseline = onBaseline ? max(baselines.marker, baselines.content) : baselines.content
    let tops: (marker: CGFloat, content: CGFloat) =
      onBaseline ? (baseline - baselines.marker, baseline - baselines.content) : (0, 0)
    return (
      CGSize(width: start + content.width, height: max(tops.marker + marker.height, tops.content + content.height)),
      baseline, CGPoint(x: 0, y: tops.marker), CGPoint(x: start, y: tops.content), proposal
    )
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    measure(proposal.width, subviews).size
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let places = measure(bounds.width, subviews)
    subviews[0].place(
      at: CGPoint(x: bounds.minX + places.marker.x, y: bounds.minY + places.marker.y), proposal: .unspecified)
    subviews[1].place(
      at: CGPoint(x: bounds.minX + places.content.x, y: bounds.minY + places.content.y), proposal: places.proposal)
  }

  func explicitAlignment(
    of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) -> CGFloat? {
    guide == .firstTextBaseline ? measure(bounds.width, subviews).baseline : nil
  }
}

extension [TextMarkdown.Block] {
  /// The box of the task these blocks are.
  fileprivate var box: String? {
    if case .text(let nodes, _)? = first, case .checked(let checked)? = nodes.first {
      TextMarkdown.box(checked)
    } else {
      nil
    }
  }
}

extension TextMarkdown {
  /// `text` of one line with its inline Markdown as styles, for a text built of more than it.
  static func styled(_ text: String, links: Bool = false) -> AttributedString { inline(text).styled(links: links) }
}

extension [TextMarkdown.Inline] {
  /// A task's text without its box and the space after it.
  fileprivate var withoutBox: Self {
    var rest = Array(dropFirst())
    if case .text(let text)? = rest.first { rest[0] = .text(String(text.drop { $0 == " " })) }
    return rest
  }

  /// The nodes as one styled string, whose font, size and colour stay the place's own.
  func styled(links: Bool) -> AttributedString {
    reduce(into: AttributedString()) { $0 += $1.styled(links: links, intent: []) }
  }
}

extension TextMarkdown.Inline {
  /// `intent`: what the nodes around this one style it with.
  fileprivate func styled(links: Bool, intent: InlinePresentationIntent) -> AttributedString {
    func text(_ text: String, _ intent: InlinePresentationIntent) -> AttributedString {
      var result = AttributedString(text)
      if !intent.isEmpty { result.inlinePresentationIntent = intent }
      return result
    }
    func all(_ children: [TextMarkdown.Inline], _ intent: InlinePresentationIntent) -> AttributedString {
      children.reduce(into: AttributedString()) { $0 += $1.styled(links: links, intent: intent) }
    }
    switch self {
    case .text(let content): return text(content, intent)
    // Monospaced, as in the app's Markdown documents.
    case .code(let content): return text(content, intent.union(.code))
    case .strong(let children): return all(children, intent.union(.stronglyEmphasized))
    case .emphasis(let children): return all(children, intent.union(.emphasized))
    case .strike(let children): return all(children, intent.union(.strikethrough))
    case .link(let href, let children):
      var result = all(children, intent)
      if links, let href { result.link = TextMarkdown.address(href) }
      return result
    case .image(let description, _): return text(description, intent)
    case .formula, .checked: return text(TextMarkdown.plain([self]), intent)
    }
  }
}
