import OctoboardClient
import SwiftUI

/// The text of one block, with the images embedded in it (a description's alone) each on a line of its own.
struct TextMarkdownParagraph: View {
  var nodes: [TextMarkdown.Inline]
  var links: Bool

  var body: some View {
    let pieces = Self.pieces(nodes)
    if pieces.count == 1, case .text(let nodes) = pieces[0] {
      Text(nodes.styled(links: links))
    } else {
      VStack(alignment: .leading, spacing: 4) {
        ForEach(Array(pieces.enumerated()), id: \.offset) { _, piece in
          switch piece {
          case .text(let nodes): Text(nodes.styled(links: links))
          case .image(let image, let link): DescriptionImage(image: image, link: links ? link : nil)
          }
        }
      }
    }
  }

  enum Piece: Equatable {
    case text([TextMarkdown.Inline])
    case image(ReportImages.Embedded, link: URL?)
  }

  /// `nodes` cut at the images that can be drawn, always at least one piece.
  static func pieces(_ nodes: [TextMarkdown.Inline]) -> [Piece] {
    var pieces: [Piece] = []
    for node in nodes {
      if let image = image(node) {
        pieces.append(image)
      } else if case .text(let run)? = pieces.last {
        pieces[pieces.count - 1] = .text(run + [node])
      } else {
        pieces.append(.text([node]))
      }
    }
    let shown = pieces.compactMap { piece -> Piece? in
      guard case .text(let run) = piece, pieces.count > 1 else { return piece }
      let trimmed = Self.trimmed(run)
      return TextMarkdown.plain(trimmed).isEmpty ? nil : .text(trimmed)
    }
    return shown.isEmpty ? [.text([])] : shown
  }

  private static func image(_ node: TextMarkdown.Inline) -> Piece? {
    switch node {
    case .image(let description, let source?): .image(.init(alt: description, source: source), link: nil)
    case .link(let href, let children):
      if children.count == 1, case .image(let image, _)? = image(children[0]) {
        .image(image, link: href.flatMap(TextMarkdown.address))
      } else {
        nil
      }
    case .strong(let children), .emphasis(let children), .strike(let children):
      children.count == 1 ? image(children[0]) : nil
    default: nil
    }
  }

  /// A run beside an image, without the spaces and line breaks that set it apart from it.
  private static func trimmed(_ run: [TextMarkdown.Inline]) -> [TextMarkdown.Inline] {
    var run = run
    if case .text(let text)? = run.first { run[0] = .text(String(text.drop(while: \.isWhitespace))) }
    if case .text(var text)? = run.last {
      while text.last?.isWhitespace == true { text.removeLast() }
      run[run.count - 1] = .text(text)
    }
    return run
  }
}

/// An image embedded in a description, no wider than its place. A tap opens it in the image viewer, or its link where it
/// is one, with a control beside it that opens the image. One that cannot be read is its description.
private struct DescriptionImage: View {
  var image: ReportImages.Embedded
  var link: URL?
  @State private var drawn: PlatformImage?
  @State private var showing = false
  @Environment(\.openURL) private var openURL
  @Environment(\.localizer) private var l

  private var name: String {
    let description = image.alt.trimmingCharacters(in: .whitespacesAndNewlines)
    return description.isEmpty ? l.shared("composer.image") : description
  }

  var body: some View {
    Group {
      if let drawn {
        HStack(alignment: .top, spacing: 0) {
          Button {
            if let link { openURL(link) } else { showing = true }
          } label: {
            Image(platform: drawn).resizable().scaledToFit().frame(maxWidth: drawn.size.width, alignment: .leading)
              .touchTarget()
          }
          .accessibilityLabel(Text(verbatim: name))
          .accessibilityRemoveTraits(link == nil ? [] : .isButton)
          .accessibilityAddTraits(link == nil ? [] : .isLink)
          if link != nil {
            Button {
              showing = true
            } label: {
              LucideIcon.expand.actionIcon(size: 17).frame(width: touchTargetSide, height: touchTargetSide)
            }
            .accessibilityLabel(Text(verbatim: l.shared("viewer.image.showImage")))
          }
        }
        .buttonStyle(.borderless)
      } else {
        Text(verbatim: name)
      }
    }
    .task(id: image.source) { drawn = await ReportDataImage.load(image.source) }
    .toastSheet(isPresented: $showing) { ReportImageViewer(image: image, name: name) }
  }
}
