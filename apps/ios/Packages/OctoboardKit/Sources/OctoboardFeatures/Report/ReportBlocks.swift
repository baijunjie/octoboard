import Foundation
import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Textual

#if canImport(UIKit)
  import UIKit
#endif

/// A page's Markdown through the shared renderer. Raw HTML stays the text it was written as (the renderer draws none),
/// an image shows only from a `data:image/…` URL (`ReportImages`), and a link to an absolute web or mail address opens
/// in the system browser when tapped; a relative link or a link to a heading is plain text.
///
/// Tapping an image opens it in the image viewer, zoomed and panned there; an image that is a link keeps its link, with
/// an expand control right after it that opens the image. VoiceOver reads a piece holding images as one element, its
/// blocks set apart and each image named in its place, and offers its images and links as its actions, in the text's
/// order.
struct ReportMarkdown: View {
  var text: String
  @Environment(\.openURL) private var openURL
  @Environment(\.localizer) private var l
  @State private var opened: OpenedImage?

  var body: some View {
    // A page's text needs the transform only where it can hold an image the app draws or a linked image; the images
    // themselves are worked out per prose piece, once per its text.
    let mayHoldImages = text.range(of: "data:", options: .caseInsensitive) != nil || text.contains("[![")
    // One block among the page's others in its scroll view, so laid out whole (`MarkdownView`'s `lazy`).
    MarkdownView(
      text,
      lazy: false,
      imageLoader: { source in await ReportDataImage.load(source) },
      transform: mayHoldImages ? openable : nil,
      onOpenLink: open
    )
    .sheet(item: $opened) { opened in
      ReportImageViewer(image: opened.image, name: name(opened.image))
    }
  }

  /// Opens a tapped link: an image's in the viewer, an absolute web or mail address outside the app, nothing else.
  private func open(_ url: URL) {
    if let image = ReportImages.opened(url) {
      opened = OpenedImage(image: image)
      return
    }
    guard ReportImages.isOpenable(url) else { return }
    openURL(url)
  }

  /// The name an image is shown and read by: its description, else the word for an image.
  private func name(_ image: ReportImages.Embedded) -> String {
    let alt = image.alt.trimmingCharacters(in: .whitespacesAndNewlines)
    return alt.isEmpty ? l.shared("composer.image") : alt
  }

  /// Rewrites each prose piece's linked images before it is parsed (`ReportImages.prepared`), then links each image to
  /// the viewer, an expand control after an image that is a link (`ReportImages.makeOpenable`). VoiceOver, which cannot
  /// activate an image inside the text and reads it as nothing, reads a piece holding images as one element, with each
  /// image named in its place, and opens each image and each link by an action of the piece, in the text's order: an
  /// image by its name, a link by its text, a linked image's link by the image's name followed by Show image for the
  /// image (`ReportImages.readable`).
  private var openable: MarkdownTransform {
    let name = name
    let show = { (image: ReportImages.Embedded) in opened = OpenedImage(image: image) }
    let follow = open
    let showImage = l.shared("viewer.image.showImage")
    return MarkdownTransform(
      // The images' names follow the language, so a switch of it redoes the pieces.
      id: "report-images-\(l.locale.identifier)", prepare: ReportImages.prepared,
      accessibility: { piece in
        guard let readable = ReportImages.readable(piece, name: name) else { return nil }
        return MarkdownPieceAccessibility(
          label: readable.label,
          actions: readable.actions.map { action in
            switch action {
            case .image(let image, let linked):
              // A linked image's own name is its link's, which comes before it.
              .init(name: linked ? showImage : name(image)) { show(image) }
            case .link(let text, let url):
              .init(name: text) { follow(url) }
            }
          })
      }
    ) { parsed in
      ReportImages.makeOpenable(&parsed) { link in
        var control = AttributedString("\u{FFFC}")
        control.textual.attachment = AnyAttachment(ExpandAttachment())
        control.link = link
        return control
      }
    }
  }

  private struct OpenedImage: Identifiable {
    let id = UUID()
    var image: ReportImages.Embedded
  }
}

/// The expand control after an image that is a link: the image's link stays the image's, and this opens the image. Its
/// glyph is drawn at the text's size, on the text's line, and its touch target is 44 points wide. Textual takes a tap
/// on the attachment's own bounds on the line (`TextLinkInteraction`), so the target reaches no higher than the line
/// without growing it, as a mark in running text need not; VoiceOver opens the image by the piece's action instead.
private struct ExpandAttachment: Attachment {
  var description: String { "" }
  var selectionStyle: AttachmentSelectionStyle { .text }

  var body: some View {
    // The view is drawn at the size `sizeThatFits` gave it, its line's height; the glyph keeps to the text's size.
    GeometryReader { proxy in
      Image(systemName: "arrow.up.left.and.arrow.down.right")
        .font(.system(size: proxy.size.height * 0.6, weight: .semibold))
        .foregroundStyle(Color.accentColor)
        .frame(width: proxy.size.width, height: proxy.size.height)
    }
  }

  func baselineOffset(in environment: TextEnvironmentValues) -> CGFloat { line(environment).descender }

  func sizeThatFits(_: ProposedViewSize, in environment: TextEnvironmentValues) -> CGSize {
    CGSize(width: 44, height: line(environment).height)
  }

  /// The height and descender of a line of body text at the environment's text size, which the control keeps to.
  private func line(_ environment: TextEnvironmentValues) -> (height: CGFloat, descender: CGFloat) {
    #if canImport(UIKit)
      let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(environment.dynamicTypeSize))
      let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits)
      return (font.lineHeight, font.descender)
    #else
      return (22, -4)
    #endif
  }
}

/// An image of a page opened for itself: fitted, zoomed and panned as the file viewer's image is.
private struct ReportImageViewer: View {
  var image: ReportImages.Embedded
  var name: String
  @Environment(\.dismiss) private var dismiss
  @Environment(\.localizer) private var l

  var body: some View {
    NavigationStack {
      Group {
        if let data = ReportImages.bytes(of: image.source), let drawn = PlatformImage(data: data) {
          ZoomableImageView(image: drawn, name: name)
        } else {
          Text(verbatim: name).foregroundStyle(.secondary)
        }
      }
      .navigationTitle(Text(verbatim: name))
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(l.shared("common.close")) { dismiss() }
        }
      }
    }
  }
}

/// An image carried inline as a `data:image/…` URL: the only image a page may show, so a page cannot make the app
/// request anything.
enum ReportDataImage {
  static func load(_ source: String) async -> PlatformImage? {
    ReportImages.bytes(of: source).flatMap(PlatformImage.init(data:))
  }
}

/// A block's label above it.
private struct BlockLabel: View {
  var label: String?

  var body: some View {
    if let label {
      Text(verbatim: label).font(.caption.weight(.medium)).foregroundStyle(.secondary)
    }
  }
}

/// `callout`: a highlighted note in a tone (an unknown tone reads as `info`), with an optional bold title.
struct ReportCallout: View {
  var callout: ControlOutput.Component.Callout
  @Environment(\.localizer) private var l

  private var tone: (symbol: String, tint: Color, key: String) {
    switch callout.tone {
    case .success?: ("checkmark.circle.fill", .green, "report.callout.success")
    case .warning?: ("exclamationmark.triangle.fill", .orange, "report.callout.warning")
    case .danger?: ("exclamationmark.octagon.fill", .red, "report.callout.danger")
    default: ("info.circle.fill", .accentColor, "report.callout.info")
    }
  }

  var body: some View {
    let tone = tone
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: tone.symbol).foregroundStyle(tone.tint).padding(.top, 2)
        .accessibilityLabel(l.shared(tone.key))
      VStack(alignment: .leading, spacing: 4) {
        if let title = callout.title { Text(verbatim: title).font(.subheadline.weight(.semibold)) }
        ReportMarkdown(text: callout.text)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(12)
    .background(tone.tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(tone.tint.opacity(0.35), lineWidth: 0.5))
    .accessibilityElement(children: .combine)
  }
}

/// `key_values`: keys in one column, values in the other.
struct ReportKeyValues: View {
  var items: [ControlOutput.KeyValueItem]
  @Environment(\.localizer) private var l

  var body: some View {
    Grid(alignment: .topLeading, horizontalSpacing: 16, verticalSpacing: 6) {
      ForEach(Array(items.enumerated()), id: \.offset) { _, item in
        GridRow {
          Text(verbatim: item.key).font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
          Text(
            verbatim: ReportTable.text(
              of: item.value, locale: l.locale, yes: l.shared("report.yes"), no: l.shared("report.no"))
          )
          .font(.subheadline)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
    }
  }
}

/// `stat`: a figure with its label and, optionally, its change coloured by sentiment and marked by a trend arrow.
struct ReportStat: View {
  var stat: ControlOutput.Component.Stat
  @Environment(\.localizer) private var l

  private var value: String {
    switch stat.value {
    case .string(let text): text
    case .number(let number): ReportTable.text(of: .number(number), locale: l.locale, yes: "", no: "")
    }
  }

  /// A trend this build does not know has no arrow and no words.
  private var trend: (symbol: String, key: String)? {
    switch stat.trend {
    case .up?: ("arrow.up", "report.stat.trendUp")
    case .down?: ("arrow.down", "report.stat.trendDown")
    case .flat?: ("arrow.right", "report.stat.trendFlat")
    default: nil
    }
  }

  /// A sentiment this build does not know reads as neutral.
  private var tint: Color {
    switch stat.sentiment {
    case .positive?: .green
    case .negative?: .red
    default: .secondary
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: stat.label).font(.caption).foregroundStyle(.secondary)
      Text(verbatim: value).font(.title2.weight(.semibold)).monospacedDigit()
      if stat.change != nil || trend != nil {
        HStack(spacing: 4) {
          if let trend {
            Image(systemName: trend.symbol).accessibilityLabel(l.shared(trend.key))
          }
          if let change = stat.change { Text(verbatim: change) }
        }
        .font(.subheadline)
        .foregroundStyle(tint)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

/// A block of text to copy: its copy button floats over the top end corner and puts exactly the block's text on the
/// clipboard. Copying changes nothing on the page, so it works on a read-only page too.
private struct CopyBox<Content: View>: View {
  var text: String
  var label: String?
  @ViewBuilder var content: Content
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      BlockLabel(label: label)
      content
        .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator, lineWidth: 0.5))
        .overlay(alignment: .topTrailing) {
          Button {
            copy()
          } label: {
            Image(systemName: "doc.on.doc")
              .font(.footnote)
              .frame(width: 32, height: 32)
              .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 8))
              .touchTarget()
          }
          .buttonStyle(.plain)
          .padding(4)
          .accessibilityLabel(label.map { l.shared("report.copyNamed", l.isolated($0)) } ?? l.shared("common.copy"))
        }
    }
  }

  private func copy() {
    #if canImport(UIKit)
      UIPasteboard.general.string = text
    #endif
    toasts?.show(kind: "copied", l.shared("common.copied"))
  }
}

/// The height of a code or diff block: its lines at the text size in force, to a cap past which it scrolls inside.
private func blockHeight(lines: Int, lineHeight: CGFloat, extra: CGFloat = 20, cap: CGFloat = 360) -> CGFloat {
  min(CGFloat(max(lines, 1)) * lineHeight + extra, cap)
}

/// `code`: highlighted for its language, lines kept whole and scrolling sideways.
struct ReportCodeBlock: View {
  var code: ControlOutput.Component.Code
  @ScaledMetric(relativeTo: .footnote) private var lineHeight = 17.0

  var body: some View {
    CopyBox(text: code.code, label: code.label) {
      CodeView(
        text: code.code, language: code.language.flatMap { CodeLanguage.forFenceInfo($0) }, wrap: false,
        showsLineNumbers: false
      )
      .frame(
        height: blockHeight(
          lines: code.code.split(separator: "\n", omittingEmptySubsequences: false).count, lineHeight: lineHeight))
    }
    .environment(\.layoutDirection, .leftToRight)
  }
}

/// `diff`: a unified diff with its added and removed lines tinted.
struct ReportDiffBlock: View {
  var diff: ControlOutput.Component.Diff
  @ScaledMetric(relativeTo: .footnote) private var lineHeight = 17.0

  var body: some View {
    CopyBox(text: diff.diff, label: diff.label) {
      DiffView(patch: diff.diff)
        .frame(
          height: blockHeight(
            lines: diff.diff.split(separator: "\n", omittingEmptySubsequences: false).count, lineHeight: lineHeight,
            extra: 50, cap: 420))
    }
    .environment(\.layoutDirection, .leftToRight)
  }
}

/// `copyable`: text to copy, monospaced unless `monospace` is false (prose, which wraps).
struct ReportCopyable: View {
  var copyable: ControlOutput.Component.Copyable

  var body: some View {
    CopyBox(text: copyable.text, label: copyable.label) {
      if copyable.monospace == false {
        Text(verbatim: copyable.text)
          .font(.subheadline)
          .textSelection(.enabled)
          .padding(.vertical, 10).padding(.leading, 10).padding(.trailing, 44)
          .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        ScrollView(.horizontal) {
          Text(verbatim: copyable.text)
            .font(.system(.footnote, design: .monospaced))
            .textSelection(.enabled)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.vertical, 10).padding(.leading, 10).padding(.trailing, 44)
        }
        .environment(\.layoutDirection, .leftToRight)
      }
    }
  }
}
