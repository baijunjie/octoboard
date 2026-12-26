import OctoboardClient
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// A title that may wrap, with a short tag about it (an option's Recommended, a folder's git) that follows the title's
/// last word as one more word would: the title keeps the whole width, and a tag the last line has no room for moves
/// whole to the start of the next one. Drawn as `SoftBadge` draws its compact tag, `tint` as there.
///
/// One text, so that the lines break where the text system breaks them: the tag is a run of it, held together by word
/// joiners, and `SoftBadge`'s capsule is drawn behind the place the text's layout gives it. A tag wider than the whole
/// line, as a long one is at the largest text sizes, stands under the title as plain text, which breaks between words;
/// one with a word wider than the line shrinks to it. For a tag beside a title kept to one line, or a state that stands
/// on its own, use `SoftBadge`.
struct BadgedTitle: View {
  private let title: AttributedString
  private let name: String
  private let badge: String?
  private let tint: Color?
  @Environment(\.layoutDirection) private var direction
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.legibilityWeight) private var weight
  @Environment(\.localizer) private var l

  init(title: String, badge: String?, tint: Color? = nil) {
    self.title = AttributedString(title)
    name = title
    self.badge = badge
    self.tint = tint
  }

  /// A title an agent wrote, with its inline Markdown drawn (`InlineMarkdownText`) and its links plain text.
  init(markdown: String, badge: String?, tint: Color? = nil) {
    title = TextMarkdown.styled(markdown)
    name = TextMarkdown.withoutMarks(markdown)
    self.badge = badge
    self.tint = tint
  }

  var body: some View {
    if let badge {
      let name = Text(verbatim: l.phrases([l.isolated(name), badge]))
      let word = badge.split(separator: " ").map { width(of: String($0)) }.max() ?? 0
      // SwiftUI can push a title's last word down to keep a lone badge company. Try a separate badge line while the
      // title still fits at its ideal width, then let SwiftUI wrap both together when the title needs multiple lines.
      let choice = ViewThatFits(in: .horizontal) {
        capsuled(badge, name: name)
        capsuled(badge, name: name, onNewLine: true)
        capsuled(badge, name: name)
          .frame(idealWidth: width(of: badge) + 2 * SoftBadge.compactPadding)
        stacked(badge, name: name)
          .frame(idealWidth: word)
        stacked(badge, name: name, lines: 1)
      }
      WidthAsNeeded { choice }
    } else {
      Text(title)
    }
  }

  private func capsuled(_ badge: String, name: Text, onNewLine: Bool = false) -> some View {
    Self.text(title, badge: badge, tint: tint, direction: direction, onNewLine: onNewLine)
      .textRenderer(BadgeRenderer())
      .backgroundPreferenceValue(Text.LayoutKey.self) { layouts in
        let height = Self.capsuleHeight(at: typeSize)
        let frames = layouts.flatMap(\.layout).compactMap { BadgeCapsule(on: $0, height: height)?.frame }
        SoftBadge.backing(PlacedCapsules(frames: frames), tint: tint)
      }
      .accessibilityLabel(name)
  }

  private func stacked(_ badge: String, name: Text, lines: Int? = nil) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title)
      Text(verbatim: badge)
        .font(SoftBadge.Size.compact.font)
        .fontWeight(.regular)
        .foregroundStyle(tint ?? .primary)
        .lineLimit(lines)
        // Down to about the default text size from the largest, for a narrow column on iPad.
        .minimumScaleFactor(lines == nil ? 1 : 0.25)
    }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(name)
  }

  private func width(of text: String) -> CGFloat { Self.width(of: text, at: typeSize, weight: weight) }

  /// The width of `text` on one line in the tag's font, a little over rather than under. 0 where it cannot be told.
  static func width(of text: String, at size: DynamicTypeSize, weight: LegibilityWeight? = nil) -> CGFloat {
    #if canImport(UIKit)
      let traits = UITraitCollection {
        $0.preferredContentSizeCategory = UIContentSizeCategory(size)
        $0.legibilityWeight = UILegibilityWeight(weight)
      }
      let font = UIFont.preferredFont(forTextStyle: .caption1, compatibleWith: traits)
      return (text as NSString).size(withAttributes: [.font: font]).width.rounded(.up) + 1
    #else
      return 0
    #endif
  }

  static func text(
    _ title: AttributedString, badge: String, tint: Color?, direction: LayoutDirection, onNewLine: Bool = false
  ) -> Text {
    // The mark sets the direction the line runs in and the isolate keeps the title's own within it, so the tag follows
    // the title in the interface's direction whatever the two are written in.
    let mark = direction == .rightToLeft ? "\u{200F}" : "\u{200E}"
    let title = Text(AttributedString("\(mark)\u{2068}") + title + AttributedString("\u{2069}"))
    // The badge gets the interface's direction again when it starts its own paragraph.
    let separator = onNewLine ? Text(verbatim: "\n\(mark)") : Text(verbatim: " ").kerning(3)
    let gap = separator.customAttribute(BadgePart.gap)
    let padding = Text(Image(size: CGSize(width: SoftBadge.compactPadding, height: 1)) { _ in })
      .customAttribute(BadgePart.padding)
    let label = Text(verbatim: "\u{2060}\(unbroken(badge))\u{2060}")
      .font(SoftBadge.Size.compact.font)
      .fontWeight(.regular)
      .foregroundStyle(tint ?? .primary)
      .customAttribute(BadgePart.label)
    return Text("\(title)\(gap)\(padding)\(label)\(padding)")
  }

  /// The height of a line of the tag's font, which `SoftBadge` takes; the characters of some scripts report less. 0
  /// where it cannot be told, leaving the capsule as high as the characters.
  static func capsuleHeight(at size: DynamicTypeSize) -> CGFloat {
    #if canImport(UIKit)
      let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
      return UIFont.preferredFont(forTextStyle: .caption1, compatibleWith: traits).lineHeight
    #else
      return 0
    #endif
  }

  /// `text` with nowhere for a line to break. The joiners go only between characters of the scripts written without
  /// spaces, as one within an Arabic word could part its letters.
  static func unbroken(_ text: String) -> String {
    var result = ""
    var last: Character?
    for character in text {
      if let last, breaksBetweenLetters(last) || breaksBetweenLetters(character) { result.append("\u{2060}") }
      result.append(character == " " ? "\u{00A0}" : character)
      last = character
    }
    return result
  }

  private static func breaksBetweenLetters(_ character: Character) -> Bool {
    character.unicodeScalars.contains { scalar in
      switch scalar.value {
      case 0x0E00...0x0E7F, 0x3040...0x30FF, 0xAC00...0xD7AF: true  // Thai, kana, Hangul
      default: scalar.properties.isIdeographic
      }
    }
  }
}

/// Marks the runs of a `BadgedTitle` that follow its title: the space before the tag, and the tag's capsule.
enum BadgePart: TextAttribute {
  case gap, padding, label
}

/// Centres the tag's text on its line, moving it off the baseline it shares with the larger title.
struct BadgeRenderer: TextRenderer {
  func draw(layout: Text.Layout, in context: inout GraphicsContext) {
    for line in layout {
      var centred = context
      if let tag = BadgeCapsule(on: line, height: 0) { centred.translateBy(x: 0, y: tag.shift) }
      for run in line {
        if run[BadgePart.self] == nil { context.draw(run) } else { centred.draw(run) }
      }
    }
  }
}

/// The capsule of the tag's part on a line, centred on the line.
struct BadgeCapsule {
  /// In the coordinates of the text.
  var frame: CGRect
  /// How far the tag's text moves to stand in the middle of it.
  var shift: CGFloat

  /// At least `height` high; nil on a line without the tag.
  init?(on line: Text.Layout.Line, height: CGFloat) {
    var label = CGRect.null
    var whole = CGRect.null
    for run in line {
      guard let part = run[BadgePart.self], part != .gap else { continue }
      let bounds = run.typographicBounds.rect
      whole = whole.union(bounds)
      if part == .label { label = label.union(bounds) }
    }
    guard !label.isNull else { return nil }
    let middle = line.typographicBounds.rect.midY
    let height = max(height, label.height)
    frame = CGRect(x: whole.minX, y: middle - height / 2, width: whole.width, height: height)
    shift = middle - label.midY
  }
}

/// Capsules at places of their own within a view, which are not mirrored: a text's layout tells them as they stand.
private struct PlacedCapsules: InsettableShape {
  var frames: [CGRect]
  var inset: CGFloat = 0

  var layoutDirectionBehavior: LayoutDirectionBehavior { .fixed }

  func path(in rect: CGRect) -> Path {
    Path { path in
      for frame in frames { path.addPath(Capsule().path(in: frame.insetBy(dx: inset, dy: inset))) }
    }
  }

  func inset(by amount: CGFloat) -> PlacedCapsules {
    PlacedCapsules(frames: frames, inset: inset + amount)
  }
}

/// Asked for its ideal size, its one view takes all the width it can use, as a text does. `ViewThatFits` would answer
/// with the ideal width of what it shows, the least one here, and a switch's row would be as high as that is.
private struct WidthAsNeeded: Layout {
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    subviews.first?.sizeThatFits(filled(proposal)) ?? .zero
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(at: bounds.origin, proposal: filled(proposal))
  }

  private func filled(_ proposal: ProposedViewSize) -> ProposedViewSize {
    ProposedViewSize(width: proposal.width ?? .infinity, height: proposal.height)
  }
}
