import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A change of the Git mode in the viewer ("Opening a change" and "What it shows" in
/// `docs/product/project-pane-git-change-viewer.md`), pushed onto the panel's stack: a header with its tags, source and
/// counts, then the diff, the file or the stand-in the change calls for.
struct ChangeScreen: View {
  let client: DeviceClient
  let git: GitModel
  var key: String
  var open: (FileTarget) -> Void
  /// Shows the change with this key in place of this one (Previous file and Next file).
  var move: (String) -> Void

  @State private var viewer: ChangeViewerModel?
  /// The change as last listed, kept when a listing no longer has it.
  @State private var item: ChangeItem?
  @State private var actions = ChangeViewActions.none
  @AppStorage("files.diffSplit") private var split = false
  @AppStorage("viewer.wrap") private var wrap = ViewerWrapButton.initialValue
  @AppStorage("viewer.svgSource") private var svgSource = false
  @AppStorage("viewer.markdownSource") private var markdownSource = false
  /// Set when the SVG shown could not be drawn as its image, so its text is shown instead, with no choice.
  @State private var svgFailed = false
  @Environment(\.localizer) private var l
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL

  var body: some View {
    Group {
      if let viewer {
        ChangeBody(
          client: client, git: git, viewer: viewer, wrap: wrap, split: split, rendered: rendered(viewer),
          imageFailed: svgFailed,
          open: open)
      } else {
        Color.clear.loadingToast(l.shared("viewer.loading"))
      }
    }
    .onPreferenceChange(ChangeViewActions.self) { [actions = $actions] in actions.wrappedValue = $0 }
    .navigationTitle(item?.name ?? "")
    .navigationBarTitleDisplayModeInline()
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if let rendered = viewer.flatMap(rendered) {
          SourceChoiceButton(kind: rendered.kind, showsRendered: rendered.showsRendered) {
            switch rendered.kind {
            case .markdown: markdownSource = rendered.showsRendered
            case .svg: svgSource = rendered.showsRendered
            }
          }
        }
        Button {
          if let previous { move(previous) }
        } label: {
          LucideIcon.chevronLeft.actionIcon().flipsForRightToLeftLayoutDirection(true)
        }
        .disabled(previous == nil)
        .accessibilityLabel(l.shared("viewer.previous"))
        Button {
          if let next { move(next) }
        } label: {
          LucideIcon.chevronRight.actionIcon().flipsForRightToLeftLayoutDirection(true)
        }
        .disabled(next == nil)
        .accessibilityLabel(l.shared("viewer.next"))
        if actions != .none || fileTarget != nil {
          Menu {
            if actions != .none {
              ViewerWrapButton(wrap: $wrap)
            }
            if actions == .twoSides {
              Button {
                split.toggle()
              } label: {
                Label(
                  l.shared(split ? "viewer.layout.unified" : "viewer.layout.split"), lucide: split ? .columns2 : .rows2)
              }
            }
            if let target = fileTarget {
              Button {
                open(target)
              } label: {
                Label(l.app("files.change.openFile"), lucide: .fileText)
              }
            }
          } label: {
            LucideIcon.ellipsisVertical.actionIcon()
          }
          .accessibilityLabel(l.app("common.more"))
          .accessibilityIdentifier("change-more")
        }
      }
    }
    .task(id: key) {
      svgFailed = false
      guard let found = git.item(key: key) ?? item, let origin = git.origin(of: found) else { return }
      item = found
      let model = ChangeViewerModel(client: client, project: git.project, item: found, origin: origin)
      viewer = model
      await model.start()
      #if DEBUG
        // `-demoExpand <run>` shows the first 20 lines at the top of that run of unchanged lines, for screenshots.
        if UserDefaults.standard.object(forKey: "demoExpand") != nil {
          let run = UserDefaults.standard.integer(forKey: "demoExpand")
          await model.reveal(run, run == 0 ? .bottom : .top)
        }
      #endif
    }
    .onChange(of: git.item(key: key)?.versions) {
      guard let newer = git.item(key: key) else { return }
      item = newer
      Task { await viewer?.listed(newer) }
    }
    // A body read anew (a new version of the file, another side) gets a fresh try at its image.
    .onChange(of: viewer?.wholeBody) { svgFailed = false }
    .onChange(of: client.isConnected) { was, now in
      if now && !was { Task { await viewer?.reconnected() } }
    }
    .onChange(of: viewer?.worktreeGone) { _, gone in
      if gone == true { dismiss() }
    }
  }

  /// The rendered-or-source choice of a Markdown file or an SVG the change shows whole (`ChangeViewerModel.wholeBody`;
  /// "An SVG as an image or as its source" in `docs/product/file-viewer.md` and "What it shows" in
  /// `docs/product/project-pane-git-change-viewer.md`); nil for any other change, a path in conflict (shown as its
  /// text), and an SVG whose image could not be drawn.
  private func rendered(_ viewer: ChangeViewerModel) -> RenderedShown? {
    guard let item, case .text? = viewer.wholeBody else { return nil }
    let document = fileTarget.map { target in
      RenderedShown.Document(
        imageLoader: DocumentLinks.imageLoader(client: client, target: target),
        openLink: { url in
          switch DocumentLinks.destination(of: url, from: target) {
          case .file(let file): open(file)
          case .external(let address): openURL(address)
          case nil: break
          }
        })
    }
    if ViewerBody.isSVGName(item.name) {
      guard !svgFailed else { return nil }
      return RenderedShown(
        kind: .svg, showsRendered: !svgSource, document: document, failed: { svgFailed = true })
    }
    guard ViewerBody.isMarkdownName(item.name) else { return nil }
    return RenderedShown(kind: .markdown, showsRendered: !markdownSource, document: document, failed: {})
  }

  /// The changes with a row on screen, in order: those in a folded section, under a folded commit or, grouped by
  /// folder, under a folded folder are passed.
  private var visibleKeys: [String] { git.visibleItems.map(\.key) }

  private var previous: String? {
    guard let index = visibleKeys.firstIndex(of: key), index > 0 else { return nil }
    return visibleKeys[index - 1]
  }

  private var next: String? {
    guard let index = visibleKeys.firstIndex(of: key), index + 1 < visibleKeys.count else { return nil }
    return visibleKeys[index + 1]
  }

  /// The file behind the change, read from the side its source names: the file on disk, the index or the commit.
  private var fileTarget: FileTarget? {
    guard let item, let origin = git.origin(of: item),
      let source = ChangeReads.fileSource(item, origin: origin)
    else { return nil }
    return FileTarget(project: git.project, worktree: source.worktree, path: source.path, from: source.from)
  }
}

/// The content on screen tells the change menu which text controls apply.
enum ChangeViewActions: PreferenceKey {
  case none, text, twoSides

  static let defaultValue = Self.none

  static func reduce(value: inout Self, nextValue: () -> Self) {
    let next = nextValue()
    if next != .none { value = next }
  }
}

/// The header and what the change shows.
struct ChangeBody: View {
  let client: DeviceClient
  let git: GitModel
  @Bindable var viewer: ChangeViewerModel
  var wrap: Bool
  var split = false
  /// How a Markdown file or an SVG shown whole is drawn; nil where the change shows none.
  var rendered: RenderedShown?
  /// Whether the SVG shown whole could not be drawn as its image, so it shows as its text under a note saying so.
  var imageFailed: Bool
  var open: (FileTarget) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.announce) private var announce

  var body: some View {
    VStack(spacing: 0) {
      ChangeHeader(git: git, viewer: viewer)
      Divider()
      content
    }
    // The file of a change with no lines to draw arrives after the change is drawn, so its note is spoken once the read
    // settles, as the desktop's viewer speaks it: once per note, not again when the file read anew says the same.
    .onChange(of: wholeNote) { _, note in
      guard let note else { return }
      announce(note)
    }
  }

  @ViewBuilder
  private var content: some View {
    switch viewer.state {
    case .loading:
      Color.clear.loadingToast(l.shared("viewer.loading"))
    case .disconnected:
      stand(
        l.shared("viewer.disconnected"), description: l.shared("viewer.disconnected.change.description"),
        symbol: .unplug)
    case .failed(let failure):
      FailureView(
        title: l.shared("viewer.error"), failure: failure,
        explanation: failure.isChanging ? l.shared("git.error.changeChanging") : nil
      ) {
        Task { await viewer.load(askedByPerson: true) }
      }
    case .conflict(let body):
      FileBodyView(name: viewer.item.name, body: body, wrap: wrap)
    case .loaded(let change):
      loaded(change)
    }
  }

  @ViewBuilder
  private func loaded(_ change: LoadedChange) -> some View {
    switch change.presentation {
    case .text(let patch):
      VStack(spacing: 0) {
        notices(change)
        // Keep measured widths while expanding this change, but start fresh when stepping to another file.
        diff(patch).id(viewer.item.key)
        expansionBar
      }
    case .identical, .renamedUnchanged:
      whole(identical: change.presentation == .identical)
    case .unreadable:
      stand(l.shared("viewer.change.unreadable"), description: l.shared("viewer.change.contentNotShown"))
    case .binary(let old, let new):
      stand(l.shared("viewer.change.binary"), description: sizes(old, new), symbol: .fileQuestion)
    case .image(let old, let new):
      ImageChange(old: old, new: new)
    case .single(let body):
      fileBody(body)
    case .notFile(let kind):
      if kind == .submodule {
        stand(
          l.shared("viewer.change.submodule"), description: l.shared("viewer.change.submodule.description"),
          symbol: .folderGit2)
      } else {
        stand(
          l.shared("viewer.change.symlink"), description: l.shared("viewer.change.symlink.description"), symbol: .link)
      }
    case .restricted(let hidden, let path, let shown):
      VStack(spacing: 0) {
        noticeLine(
          l.shared(
            hidden == .old ? "viewer.change.outsideOld" : "viewer.change.outsideNew",
            l.isolated(FilePaths.displayed(path))),
          symbol: .triangleAlert, tint: SemanticForeground.warningMark.color)
        if let shown {
          fileBody(shown)
        } else {
          Spacer()
        }
      }
    }
  }

  /// A file shown whole, under the note that an SVG's image could not be drawn where it could not, as the file viewer
  /// notes it.
  @ViewBuilder
  private func fileBody(_ body: FileBody) -> some View {
    VStack(spacing: 0) {
      if imageFailed, ViewerBody.isSVGName(viewer.item.name) {
        noticeLine(l.shared(ViewerNote.imageAsText.messageKey), symbol: .info, tint: .secondary)
      }
      FileBodyView(name: viewer.item.name, body: body, wrap: wrap, rendered: rendered)
    }
  }

  @ViewBuilder
  private func diff(_ patch: String) -> some View {
    if let expansion = viewer.diff {
      let offered = viewer.canExpand
      let failed: Int? = if case .failed = viewer.expansion { viewer.askedRun } else { nil }
      DiffView(
        expansion.display, wrap: wrap,
        separators: DiffSeparators(
          before: expansion.separators, trailing: offered ? expansion.trailing : nil,
          reveal: offered ? { run, control in Task { await viewer.reveal(run, control) } } : nil,
          loadingRun: viewer.expansion == .loading ? viewer.askedRun : nil, failedRun: failed,
          isBusy: viewer.expansion == .loading), hasFileSummary: true, split: split)
    } else {
      DiffView(patch: patch, wrap: wrap, hasFileSummary: true, split: split)
    }
  }

  /// A change with no lines to draw: its file, read whole, under a note saying which case it is; while the read is out,
  /// the loading toast; and where the file cannot be shown, the stand-in, with why above it.
  @ViewBuilder
  private func whole(identical: Bool) -> some View {
    let standIn = Group {
      if identical {
        stand(
          l.shared("viewer.change.identical"), description: l.shared("viewer.change.identical.description"),
          symbol: .equal)
      } else {
        stand(
          l.shared("viewer.change.renamedUnchanged"), description: l.shared("viewer.change.identical.description"),
          symbol: .equal)
      }
    }
    switch viewer.whole {
    case nil:
      standIn
    case .loading:
      Color.clear.loadingToast(l.shared("viewer.loading"))
    case .shown(let body):
      VStack(spacing: 0) {
        noticeLine(wholeNote ?? "", symbol: .info, tint: .secondary)
        fileBody(body)
      }
    case .failed:
      VStack(spacing: 0) {
        noticeLine(wholeNote ?? "", symbol: .triangleAlert, tint: SemanticForeground.warningMark.color)
        standIn
      }
    case .unavailable, .changed:
      VStack(spacing: 0) {
        noticeLine(wholeNote ?? "", symbol: .info, tint: .secondary)
        standIn
      }
    }
  }

  /// The note above a change with no lines to draw once its file's read is settled: which case it is where the file is
  /// shown, why it is not where it cannot be, as the desktop words it (a read refused says no more than that).
  private var wholeNote: String? {
    guard case .loaded(let change) = viewer.state else { return nil }
    let identical = change.presentation == .identical
    switch viewer.whole {
    case .shown?:
      return l.shared(identical ? "viewer.change.identical.sentence" : "viewer.change.renamedUnchanged.sentence")
    case .failed(let failure)?:
      if case .unreadable = failure { return l.shared("viewer.change.contentNotShown") }
      return l.shared("viewer.change.contentNotShownBecause", l.isolated(l.failureText(failure)))
    case .changed?: return l.shared("viewer.change.contentChanged")
    case .unavailable?: return l.shared("viewer.change.contentUnavailable")
    case .loading?, nil: return nil
    }
  }

  @ViewBuilder
  private func notices(_ change: LoadedChange) -> some View {
    if change.isLarge {
      noticeLine(l.shared("viewer.change.patchLarge"), symbol: .info, tint: .secondary)
    }
    if let note = change.noNewline {
      noticeLine(
        l.shared(
          note == .old
            ? "viewer.change.noNewlineOld" : note == .new ? "viewer.change.noNewlineNew" : "viewer.change.noNewlineBoth"
        ),
        symbol: .info, tint: .secondary)
    }
    switch viewer.expansion {
    case .unavailable:
      noticeLine(l.shared("viewer.expand.unavailable"), symbol: .info, tint: .secondary)
    case .changed:
      noticeLine(
        l.shared("viewer.change.contentChanged"), symbol: .triangleAlert, tint: SemanticForeground.warningMark.color)
    case .failed(let failure):
      noticeLine(
        l.shared("viewer.expand.failed", l.failureText(failure)), symbol: .triangleAlert,
        tint: SemanticForeground.warningMark.color
      )
    default:
      EmptyView()
    }
  }

  /// Show whole file, which reads both sides whole where that has not been done and fills in every unchanged line.
  @ViewBuilder
  private var expansionBar: some View {
    if viewer.canExpand, viewer.diff?.hasHidden == true {
      Divider()
      // Pending while it reads, its label held under a spinner, rather than disabled, which would drop its focus.
      let loading = viewer.expansion == .loading
      Button {
        guard !loading else { return }
        Task { await viewer.expand() }
      } label: {
        HStack(spacing: 8) {
          Image(systemName: "arrow.up.and.down.text.horizontal").foregroundStyle(.tint)
          Text(verbatim: l.shared("viewer.expand.all"))
        }
        .pendingLabel(loading, plain: true)
        .frame(maxWidth: .infinity, minHeight: touchTargetSide)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }
  }

  private func noticeLine(_ text: String, symbol: LucideIcon, tint: Color) -> some View {
    Label {
      Text(verbatim: text).font(.footnote).foregroundStyle(.secondary)
    } icon: {
      symbol.view(size: 16).foregroundStyle(tint)
    }
    .labelStyle(.compactInline)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .background(.bar)
  }

  private func stand(_ title: String, description: String, symbol: LucideIcon = .fileQuestion) -> some View {
    ContentUnavailableView {
      Label {
        Text(verbatim: title)
      } icon: {
        symbol.view(size: 48)
      }
    } description: {
      Text(verbatim: description)
    }
  }

  private func sizes(_ old: Int?, _ new: Int?) -> String {
    switch (old, new) {
    case (let old?, let new?): return "\(l.size(old)) \u{2192} \(l.size(new))"
    case (let size?, nil), (nil, let size?): return l.size(size)
    default: return l.shared("viewer.download.sizeUnknown")
    }
  }
}

/// A change's title area: its tags, where a committed change is read from, its path and rename source, and its counts.
private struct ChangeHeader: View {
  let git: GitModel
  var viewer: ChangeViewerModel
  @Environment(\.localizer) private var l

  var body: some View {
    let item = viewer.item
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 6) {
        if item.section == .staged || item.section == .unstaged {
          SoftBadge(l.shared(item.section.headingKey))
        }
        SoftBadge(l.shared(item.status.tagKey), tint: ChangeStatusColour.of(item.status))
        Spacer(minLength: 0)
      }
      if case .conflicted(let change) = item.entry {
        Text(verbatim: l.shared("git.conflict.\(conflictKey(change.conflict))")).font(.footnote).foregroundStyle(
          .secondary)
      }
      if let source = sourceLine {
        Text(verbatim: source).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
          .environment(\.layoutDirection, .leftToRight)
      }
      HStack(spacing: 8) {
        PathText(FilePaths.displayed(item.path), scrollable: true).font(.caption).foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let stats = item.stats, stats.added > 0 || stats.removed > 0 {
          HStack(spacing: 4) {
            if stats.added > 0 {
              Text(verbatim: "+\(stats.added)").foregroundStyle(SemanticForeground.successText.color)
            }
            if stats.removed > 0 {
              Text(verbatim: "\u{2212}\(stats.removed)").foregroundStyle(SemanticForeground.dangerText.color)
            }
          }
          .font(.system(.caption, design: .monospaced))
          .fixedSize()
        }
      }
      .textSelection(.enabled)
      if case .from(let path)? = item.renameDetail {
        PathText(l.shared("viewer.change.renamedFrom", l.isolated(path)), scrollable: true).font(.caption)
          .foregroundStyle(
            .secondary
          )
          .textSelection(.enabled)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func conflictKey(_ kind: ControlOutput.ConflictKind) -> String {
    switch kind {
    case .bothModified: "bothModified"
    case .bothAdded: "bothAdded"
    case .bothDeleted: "bothDeleted"
    case .addedByUs: "addedByUs"
    case .addedByThem: "addedByThem"
    case .deletedByUs: "deletedByUs"
    case .deletedByThem: "deletedByThem"
    default: "bothModified"
    }
  }

  /// Where a committed change is read from, in the words of the list's own line.
  private var sourceLine: String? {
    switch viewer.origin {
    case .worktree: return nil
    case .comparison(let left, let right, let base):
      if left.empty == true {
        return l.shared(
          "git.compare.sourceRoot", l.isolated(FilePaths.displayed(right.branch)), l.isolated(shortCommit(right.commit))
        )
      }
      return l.shared(
        "git.compare.source", l.isolated(FilePaths.displayed(right.branch)),
        l.isolated(FilePaths.displayed(left.branch)), l.isolated(shortCommit(base)),
        l.isolated(shortCommit(right.commit)))
    case .commit(let commit):
      guard let parent = commit.parent else {
        return l.shared("git.commit.sourceRoot", l.isolated(shortCommit(commit.commit)))
      }
      return l.shared("git.commit.source", l.isolated(shortCommit(commit.commit)), l.isolated(shortCommit(parent)))
    }
  }
}

/// How a Markdown file or an SVG a change shows whole is drawn: rendered (the document, the image) or as its source,
/// what a document reads and opens, and what to do once an SVG's image fails to draw.
struct RenderedShown {
  struct Document {
    var imageLoader: @Sendable (String) async -> PlatformImage?
    var openLink: (URL) -> Void
  }

  var kind: SourceChoiceButton.Kind
  var showsRendered: Bool
  /// What a Markdown document reads its images from and opens its links in; nil where the change names no file to read
  /// them against, so its images show their descriptions and its links stay text.
  var document: Document?
  var failed: () -> Void
}

/// A file body: text as code (a Markdown file shown whole as its document, an SVG as its image, where `rendered` says
/// so), an image, or a note that it cannot be displayed, with its size.
private struct FileBodyView: View {
  var name: String
  var body_: FileBody
  var wrap: Bool
  var rendered: RenderedShown?
  @Environment(\.localizer) private var l

  init(name: String, body: FileBody, wrap: Bool, rendered: RenderedShown? = nil) {
    self.name = name
    body_ = body
    self.wrap = wrap
    self.rendered = rendered
  }

  var body: some View {
    switch body_ {
    case .text(let text, _):
      if let rendered, rendered.showsRendered {
        switch rendered.kind {
        case .svg:
          SVGImageView(text: text, name: name, failed: rendered.failed)
        case .markdown:
          ViewerDocument(
            document: MarkdownView(
              text, imageLoader: rendered.document?.imageLoader, onOpenLink: rendered.document?.openLink ?? { _ in }
            ))
        }
      } else {
        CodeView(text: text, language: CodeLanguage.forFileName(name), wrap: wrap)
          .preference(key: ChangeViewActions.self, value: .text)
      }
    case .image(_, let data, _):
      if let image = PlatformImage(data: data) {
        ZoomableImageView(image: image, name: name)
      } else {
        ChangeImageView(data: data)
      }
    case .binary(let size):
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("viewer.binary"))
        } icon: {
          LucideIcon.fileQuestion.view(size: 48)
        }
      } description: {
        Text(verbatim: l.size(size))
      }
    }
  }
}

/// The two images of an image change, Before and After, one above the other.
private struct ImageChange: View {
  var old: FileBody?
  var new: FileBody?
  @Environment(\.localizer) private var l

  var body: some View {
    ScrollView {
      VStack(spacing: 16) {
        side("viewer.change.before", old)
        side("viewer.change.after", new)
      }
      .padding(12)
    }
    .scrollEdgeFade()
  }

  private func side(_ title: String, _ body: FileBody?) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(verbatim: l.shared(title)).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
      Group {
        if case .image(_, let data, _)? = body {
          ChangeImageView(data: data)
        } else {
          Text(verbatim: l.shared(body == nil ? "viewer.change.absent" : "viewer.change.noContent"))
            .font(.footnote).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, minHeight: 80)
        }
      }
      .background(.fill.quaternary, in: RoundedRectangle(cornerRadius: 8))
    }
  }
}

private struct ChangeImageView: View {
  var data: Data

  var body: some View {
    if let image = PlatformImage(data: data) {
      #if canImport(UIKit)
        Image(uiImage: image).resizable().scaledToFit()
      #else
        Image(nsImage: image).resizable().scaledToFit()
      #endif
    } else {
      LucideIcon.fileImage.view(size: 26).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 80)
    }
  }
}
