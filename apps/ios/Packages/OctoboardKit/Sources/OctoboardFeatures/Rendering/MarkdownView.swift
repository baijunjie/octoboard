import OctoboardClient
import SwiftUI
import Textual

/// A GFM document drawn natively: Textual (`StructuredText`) for the prose, the app's highlighter (`CodeHighlighter`)
/// for fenced code, text selectable within a piece, Dynamic Type and light and dark from the system.
///
/// - `imageLoader` gets each image's `src` as written (percent-escapes kept, for the loader to decode once) and returns
///   the image, or `nil` to
///   show none; resolving it against the file or the daemon is the caller's. With no loader no image is fetched, and
///   in particular nothing is read from the network.
/// - `onOpenLink` gets each tapped link's URL as written, relative ones included; the caller decides what to do.
/// - `transform` changes each prose piece's text before it is parsed and what it parsed to before it is drawn (the links
///   a report page's images open by), and may give a piece what VoiceOver reads and does on it; fenced code is never
///   handed to it.
///
/// The view does not scroll. Its pieces are made lazily (`lazy`, the default; a document of a few pieces is laid out
/// whole all the same, `eagerPieces`) only where the view is the whole content of a `ScrollView`, so a document of
/// thousands of lines costs what the screen shows. A Markdown block on a report page passes `lazy: false`:
/// Textual fills a prose piece in only after its first layout, and a lazy stack that is not the
/// scroll view's own content keeps the empty first size of its pieces, so the text would take room but draw nothing, or
/// take no height at all. A piece is a few blocks of prose or one fenced block; selection does not cross
/// pieces. Task boxes show the state the text records. Footnotes, GitHub alerts and raw HTML are not drawn specially
/// (Textual has no support for them): they read as the text they are.
public struct MarkdownView: View {
  public var markdown: String
  public var imageLoader: (@Sendable (String) async -> PlatformImage?)?
  public var onOpenLink: (URL) -> Void
  /// Whether the pieces are made as they come into view; false lays them all out with the view.
  public var lazy: Bool
  /// How many pieces a lazy view still lays out whole: even as a scroll view's own content, a lazy stack keeps the empty
  /// first size of a document of a single piece (Textual fills it in only after its first layout) and draws nothing,
  /// and laying out a few pieces costs little.
  static let eagerPieces = 8
  public var transform: MarkdownTransform?
  public var style: ClientSettings.MarkdownStyle
  public var fontScale: CGFloat

  public init(
    _ markdown: String,
    lazy: Bool = true,
    imageLoader: (@Sendable (String) async -> PlatformImage?)? = nil,
    transform: MarkdownTransform? = nil,
    style: ClientSettings.MarkdownStyle = .tailwind,
    fontScale: CGFloat = 1,
    onOpenLink: @escaping (URL) -> Void = { _ in }
  ) {
    self.markdown = markdown
    self.lazy = lazy
    self.imageLoader = imageLoader
    self.transform = transform
    self.style = style
    self.fontScale = fontScale
    self.onOpenLink = onOpenLink
  }

  public var body: some View {
    document(MarkdownBlock.split(markdown))
      .frame(maxWidth: .infinity, alignment: .leading)
      .environment(
        \.openURL,
        OpenURLAction { url in
          onOpenLink(url)
          return .handled
        }
      )
      .textual.codeBlockStyle(SelectableCodeBlockStyle(base: .default))
      .textual.imageAttachmentLoader(HostImageLoader(load: imageLoader))
      .textual.textSelection(.enabled)
  }

  @ViewBuilder private func document(_ blocks: [MarkdownBlock]) -> some View {
    switch style {
    case .tailwind:
      layout(blocks, spacing: 12)
    case .github:
      layout(blocks, spacing: 16)
        .textual.codeBlockStyle(SelectableCodeBlockStyle(base: .gitHub))
        .textual.inlineStyle(InlineStyle.gitHub.link(.foregroundColor(.accentColor)))
        .textual.structuredTextStyle(.gitHub)
    case .newsprint:
      layout(blocks, spacing: 14).font(.system(.body, design: .serif))
    case .latex:
      layout(blocks, spacing: 18).font(.custom("Times New Roman", size: 18, relativeTo: .body))
        .textual.listItemSpacing(.fontScaled(top: 0.5))
    }
  }

  private func layout(_ blocks: [MarkdownBlock], spacing: CGFloat) -> some View {
    Group {
      if lazy && blocks.count > Self.eagerPieces {
        LazyVStack(alignment: .leading, spacing: spacing) { pieces(blocks) }
      } else {
        VStack(alignment: .leading, spacing: spacing) { pieces(blocks) }
      }
    }
  }

  private func pieces(_ blocks: [MarkdownBlock]) -> some View {
    ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
      switch block {
      case .prose(let text):
        MarkdownProse(text: text, transform: transform).equatable().textual.fontScale(fontScale)
      case .code(let info, let text, let closed):
        MarkdownCode(info: info, text: text, closed: closed, fontScale: fontScale).equatable()
      }
    }
  }
}

/// A change made to each prose piece of a `MarkdownView`: `prepare` to its text before it is parsed, `apply` to what it
/// parsed to. Told apart from another by its `id` (a piece is parsed again only when its text or its transform's `id`
/// changes).
public struct MarkdownTransform: Equatable {
  public var id: String
  public var prepare: @MainActor (String) -> String
  public var apply: @MainActor (inout AttributedString) -> Void
  /// What VoiceOver reads and does on a piece, given its text; nil leaves the piece as Textual makes it.
  public var accessibility: @MainActor (String) -> MarkdownPieceAccessibility?

  public init(
    id: String, prepare: @escaping @MainActor (String) -> String = { $0 },
    accessibility: @escaping @MainActor (String) -> MarkdownPieceAccessibility? = { _ in nil },
    apply: @escaping @MainActor (inout AttributedString) -> Void
  ) {
    self.id = id
    self.prepare = prepare
    self.accessibility = accessibility
    self.apply = apply
  }

  public static func == (lhs: MarkdownTransform, rhs: MarkdownTransform) -> Bool { lhs.id == rhs.id }
}

/// What VoiceOver reads on a prose piece, as one element in place of Textual's text, and the actions it offers there (the
/// piece's links among them, since its own are not reached): for a piece whose attachments Textual reads as nothing (a
/// report page's images).
public struct MarkdownPieceAccessibility {
  public struct Action {
    public var name: String
    public var perform: () -> Void

    public init(name: String, perform: @escaping () -> Void) {
      self.name = name
      self.perform = perform
    }
  }

  public var label: String
  public var actions: [Action]

  public init(label: String, actions: [Action]) {
    self.label = label
    self.actions = actions
  }
}

private struct MarkdownProse: View, Equatable {
  var text: String
  var transform: MarkdownTransform?

  var body: some View {
    if MarkdownBlock.drawsTextOutsideCode(transform?.prepare(text) ?? text) {
      document
    } else {
      // Textual crashes on a double tap where it has no text to select. Code is selected apart from the text around it
      // and turns selection on for itself (`SelectableCodeBlockStyle`).
      // TODO(gonzalezreal/textual#102, https://github.com/gonzalezreal/textual/pull/102): remove, and the style with it,
      // once a release answers for a text without a layout.
      document.textual.textSelection(.disabled)
    }
  }

  @ViewBuilder private var document: some View {
    if let transform {
      let parsed = StructuredText(text, parser: TransformingParser(transform: transform))
        .modifier(SelectableTextRefresh())
      if let accessibility = transform.accessibility(text) {
        // One element for the whole piece: a label on its blocks would be read on each of them, and its links and
        // images are offered as the piece's actions.
        parsed
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text(verbatim: accessibility.label))
          .accessibilityActions {
            ForEach(Array(accessibility.actions.enumerated()), id: \.offset) { _, action in
              Button(action.name, action: action.perform)
            }
          }
      } else {
        parsed
      }
    } else {
      StructuredText(markdown: text).modifier(SelectableTextRefresh())
    }
  }
}

/// A code block of Textual's whose text can be selected even where the text around it cannot.
/// Code whose first line is blank still crashes on a double tap: Textual does not take it for its own text.
private struct SelectableCodeBlockStyle<Base: StructuredText.CodeBlockStyle>: StructuredText.CodeBlockStyle {
  var base: Base

  func makeBody(configuration: Configuration) -> some View {
    base.makeBody(configuration: configuration).textual.textSelection(.enabled)
  }
}

/// Textual's Markdown parser, followed by a `MarkdownTransform`.
private struct TransformingParser: MarkupParser {
  var transform: MarkdownTransform

  func attributedString(for input: String) throws -> AttributedString {
    var parsed = try AttributedStringMarkdownParser.markdown().attributedString(for: transform.prepare(input))
    transform.apply(&parsed)
    return parsed
  }
}

/// A fenced block: its text wrapped in a tinted box, coloured when the fence names a language the highlighter knows.
struct MarkdownCode: View, Equatable {
  /// Past this many bytes a block is shown plain.
  private static let highlightLimit = 64 << 10

  var info: String
  var text: String
  var closed: Bool
  var fontScale: CGFloat
  @ScaledMetric(relativeTo: .footnote) private var codeSize = 13.0

  /// The highlighting, with the text and appearance it was made for: shown only while they are still the block's.
  @State private var colored: SourceMatched<ColorKey, AttributedString>?
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let key = ColorKey(info: info, text: text, dark: scheme == .dark)
    ViewerFragment(text: colored?.value(for: key) ?? AttributedString(text), size: codeSize * fontScale, wrap: true)
      .padding(10)
      .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
      // Code keeps its own order under a right-to-left interface.
      .environment(\.layoutDirection, .leftToRight)
      .task(id: key) {
        guard let language = CodeLanguage.forFenceInfo(info), text.utf8.count <= Self.highlightLimit else {
          colored = nil
          return
        }
        // A block still arriving is coloured once the text has paused for a moment, not on every append.
        if !closed {
          try? await Task.sleep(for: .milliseconds(150))
          if Task.isCancelled { return }
        }
        let highlighted = await Task.detached(priority: .userInitiated) {
          CodeHighlighter.shared.highlight(key.text, language: language, dark: key.dark)
        }.value
        colored = SourceMatched(source: key, value: highlighted)
      }
  }

  private struct ColorKey: Hashable, Sendable {
    var info: String
    var text: String
    var dark: Bool
  }

  nonisolated static func == (lhs: MarkdownCode, rhs: MarkdownCode) -> Bool {
    lhs.info == rhs.info && lhs.text == rhs.text && lhs.closed == rhs.closed && lhs.fontScale == rhs.fontScale
  }
}

/// Textual's way to get an image: ask the caller's loader for the `src`.
private struct HostImageLoader: AttachmentLoader {
  var load: (@Sendable (String) async -> PlatformImage?)?

  func attachment(for url: URL, text: String, environment: ColorEnvironmentValues) async throws
    -> LoadedImageAttachment
  {
    guard let load, let image = await load(url.absoluteString) else { throw URLError(.fileDoesNotExist) }
    return LoadedImageAttachment(image: image, text: text)
  }
}

private struct LoadedImageAttachment: Attachment {
  private struct Box: @unchecked Sendable, Hashable {
    var image: PlatformImage
    func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(image)) }
    static func == (lhs: Box, rhs: Box) -> Bool { lhs.image === rhs.image }
  }

  private let box: Box
  let text: String

  init(image: PlatformImage, text: String) {
    box = Box(image: image)
    self.text = text
  }

  var description: String { text }

  var body: some View {
    #if canImport(UIKit)
      Image(uiImage: box.image).resizable().scaledToFit().accessibilityLabel(text)
    #else
      Image(nsImage: box.image).resizable().scaledToFit().accessibilityLabel(text)
    #endif
  }

  func sizeThatFits(_ proposal: ProposedViewSize, in _: TextEnvironmentValues) -> CGSize {
    let size = box.image.size
    guard size.width > 0, size.height > 0, let width = proposal.width else { return size }
    let fitted = min(width, size.width)
    return CGSize(width: fitted, height: fitted * size.height / size.width)
  }
}
