import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension Image {
  init(platform image: PlatformImage) {
    #if canImport(UIKit)
      self.init(uiImage: image)
    #else
      self.init(nsImage: image)
    #endif
  }
}

/// Match the desktop viewer: the icon shows the current layout and the label names the action.
struct ViewerWrapButton: View {
  /// Use the former diff preference only until a shared viewer preference is available.
  static let initialValue = UserDefaults.standard.bool(forKey: "files.diffWrap")

  @Binding var wrap: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    Button {
      wrap.toggle()
    } label: {
      Label(l.shared(wrap ? "viewer.wrap.off" : "viewer.wrap"), lucide: wrap ? .wrapText : .textAlignStart)
    }
  }
}

/// The file's name, path and size above its content, and the notes about how the content is drawn.
struct ViewerHeader: View {
  var path: String
  var size: Int?
  var notes: [ViewerNote]
  @Environment(\.localizer) private var l
  @State private var showsNotes = false

  var body: some View {
    HStack(spacing: 8) {
      Label {
        PathText(WirePath.displayed(path), scrollable: true)
      } icon: {
        FileIcon.symbol(forFile: ViewerPaths.displayedName(path)).view(size: 16)
          .foregroundStyle(.secondary)
          .accessibilityHidden(true)
      }
      .labelStyle(.compactInline)
      .frame(maxWidth: .infinity, alignment: .leading)
      if let size {
        Text(verbatim: l.size(size))
          .foregroundStyle(.secondary)
          .fixedSize()
      }
      if !notes.isEmpty {
        Button {
          showsNotes = true
        } label: {
          LucideIcon.info.view(size: 17).foregroundStyle(.tint)
            .touchTarget()
        }
        .accessibilityLabel(Text(verbatim: l.app("viewer.notes")))
        .popover(isPresented: $showsNotes) {
          VStack(alignment: .leading, spacing: 8) {
            ForEach(notes, id: \.messageKey) { note in
              Text(verbatim: l.shared(note.messageKey))
            }
          }
          .padding()
          .frame(minWidth: 240, maxWidth: 320, alignment: .leading)
          .popoverContent()
        }
      }
    }
    .font(.footnote)
    .padding(.horizontal)
    .padding(.vertical, 8)
  }
}

/// The source choice of a body shown whole that has a rendered view: a Markdown file's document or an SVG's image
/// ("The header" in `docs/product/file-viewer.md`). As every two-state view control ("Not by colour alone" in
/// `docs/standards/ui-accessibility.md`), its icon is the view on screen, its name says what pressing does, and it is
/// selected while the source is shown.
struct SourceChoiceButton: View {
  enum Kind {
    case markdown
    case svg
  }

  var kind: Kind
  /// Whether the rendered view (the document or the image) is on screen.
  var showsRendered: Bool
  var choose: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    Button(action: choose) {
      Label(l.shared(nameKey), lucide: showsRendered ? renderedSymbol : .codeXml)
    }
    .accessibilityAddTraits(showsRendered ? [] : .isSelected)
  }

  private var renderedSymbol: LucideIcon { kind == .markdown ? .fileText : .image }

  private var nameKey: String {
    switch kind {
    case .markdown: showsRendered ? "viewer.markdown.source" : "viewer.markdown.document"
    case .svg: showsRendered ? "viewer.image.showSource" : "viewer.image.showImage"
    }
  }
}

/// What a Markdown document shown in a viewer reads and opens, relative to the file it is: its images, read from the
/// project with no slot (so they do not supersede each other), and its links, a project file opening in a viewer of its
/// own and a web or mail address outside the app.
enum DocumentLinks {
  enum Destination {
    case file(FileTarget)
    case external(URL)
  }

  static func imageLoader(client: DeviceClient, target: FileTarget) -> @Sendable (String) async -> PlatformImage? {
    { source in
      // A file outside the project has no project around it: a relative image shows its alt text.
      guard target.linkedPath == nil,
        case .file(let path, _) = ViewerAddress.resolve(source, documentPath: target.path),
        let event = try? await client.browse(
          .readProjectFile(
            .init(project: target.project, worktree: target.worktree, path: path, from: target.from))),
        case .projectFile(let reply) = event, reply.project == target.project, reply.path == path,
        case .image(_, let data, _) = ViewerBody(path: path, content: reply.file)
      else { return nil }
      return PlatformImage(data: data)
    }
  }

  /// Where a tapped link goes; nil for a link to a heading, one refused, and a relative one in a file outside the
  /// project, which stays its text.
  static func destination(of url: URL, from target: FileTarget) -> Destination? {
    switch ViewerAddress.resolve(url.relativeString, documentPath: target.path) {
    case .file(let path, _):
      guard target.linkedPath == nil else { return nil }
      return .file(FileTarget(project: target.project, worktree: target.worktree, path: path, from: target.from))
    case .external(let address):
      return .external(address)
    case .anchor, .refused:
      return nil
    }
  }
}
