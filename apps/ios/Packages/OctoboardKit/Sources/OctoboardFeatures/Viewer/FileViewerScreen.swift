import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The file the viewer shows: a path of a project, read from its worktree on disk, its index, a branch or a commit.
struct FileTarget: Hashable, Sendable {
  var project: String
  /// The worktree, by the id `project_source` gave it; nil for the one holding the project's directory.
  var worktree: String?
  /// The wire path, relative to the project's directory.
  var path: String
  /// Where it is read from; nil reads it live.
  var from: ControlInput.ReadFrom?
  /// The line to open at, from 1.
  var line: Int?
  /// Opened from a row of the Files tree (or its filter's results), whose visible files Previous and Next move through.
  var fromTree = false
  /// For a file opened from a terminal's path link with no place in the project (anywhere else on the host): the path
  /// as the terminal showed it, read with `read_path_link`; `project` is then the terminal's, empty for none, and
  /// `path` the same path, for the title.
  var linkedPath: String?

  init(
    project: String, worktree: String? = nil, path: String, from: ControlInput.ReadFrom? = nil, line: Int? = nil,
    fromTree: Bool = false, linkedPath: String? = nil
  ) {
    self.fromTree = fromTree
    self.linkedPath = linkedPath
    self.project = project
    self.worktree = worktree
    self.path = path
    self.from = from
    self.line = line
  }
}

extension ControlInput.ReadFrom: Hashable {
  public func hash(into hasher: inout Hasher) {
    hasher.combine(tag)
  }
}

/// The file viewer (`docs/product/file-viewer.md`), pushed onto the Files panel's navigation stack: a read-only view of
/// one file, as code with syntax highlighting and Find in file, as a Markdown document with its source a tap away, or
/// as an image that zooms. A file read in parts shows the download's progress until it is whole. It can be saved to
/// Files or shared, a live file too large to be shown or not read whole by copying it in parts first, and is read again
/// when the screen comes back, replacing what is shown only when its version changed. Opened from Files it moves to the
/// file before and after it ("Moving between files" in `docs/product/file-viewer.md`).
struct FileViewerScreen: View {
  let client: DeviceClient
  var target: FileTarget
  /// The files before and after the one at a path, where the viewer moves between files; nil where it shows only its
  /// own file.
  var neighbours: ((String) -> FileNeighbours)?
  /// Shows another file in place of this one.
  var move: ((FileTarget) -> Void)?

  @State private var model: FileViewerModel
  @State private var find = ViewerFindState()
  @State private var lineMark: Range<String.Index>?
  @State private var markdownChoice: Bool?
  /// Whether the person chose an SVG's source (true) or image (false) for this file; nil until they choose.
  @State private var svgChoice: Bool?
  /// Set when the SVG shown could not be drawn as its image, so its text is shown instead, with no choice.
  @State private var svgFailed = false
  @State private var linked: FileTarget?
  @State private var exporting = false
  @State private var alert: ViewerAlert?
  /// The live file copied in parts, for a file the viewer did not read whole; nil for one that cannot be.
  @State private var download: FileDownload?
  /// The copy waiting for the exporter or the share sheet, removed once either is done with it.
  @State private var exportedCopy: URL?
  @State private var sharedCopy: ViewerSharedCopy?
  /// The text whose part to quote is being chosen (`QuoteSheet`).
  @State private var quoting: QuotedFile?
  @AppStorage("viewer.wrap") private var wrap = false
  @AppStorage("viewer.markdownSource") private var markdownSource = false
  @AppStorage("viewer.svgSource") private var svgSource = false
  @Environment(\.localizer) private var l
  @Environment(\.openURL) private var openURL
  @Environment(\.toasts) private var toasts
  @Environment(\.layoutDirection) private var layoutDirection
  @Environment(\.composerInput) private var composerInput

  init(
    client: DeviceClient, target: FileTarget, neighbours: ((String) -> FileNeighbours)? = nil,
    move: ((FileTarget) -> Void)? = nil
  ) {
    self.client = client
    self.target = target
    self.neighbours = neighbours
    self.move = move
    _download = State(
      initialValue: FileDownload.rangeFile(
        project: target.project, worktree: target.worktree, path: target.path, from: target.from,
        linkedPath: target.linkedPath
      ).map {
        FileDownload(client: client, file: $0, name: ViewerPaths.saveName(target.path))
      })
    _model = State(
      initialValue: FileViewerModel(
        client: client, project: target.project, worktree: target.worktree, path: target.path, from: target.from,
        linkedPath: target.linkedPath))
  }

  var body: some View {
    exporting(content)
      .navigationTitle(ViewerPaths.displayedName(target.path))
      .navigationBarTitleDisplayModeInline()
      .toolbar { toolbar }
      .navigationDestination(item: $linked) { FileViewerScreen(client: client, target: $0) }
      .sheet(item: $quoting) { file in
        if let composerInput {
          QuoteSheet(title: ViewerPaths.displayedName(target.path), text: file.text, input: composerInput) {
            quoting = nil
          }
        }
      }
      // The copy belongs to the file it began with: moving to another file or leaving ends it.
      .onDisappear { download?.cancel() }
      .focusable()
      .focusEffectDisabled()
      .onKeyPress(keys: [.leftArrow, .rightArrow]) { press in moveWithKey(press) }
      // Reads the file when the screen appears and again each time it comes back or the connection does.
      .task(id: client.state == .connected) {
        guard client.state == .connected else { return }
        await model.load(askedByPerson: model.body == nil)
      }
      .task(id: model.shownVersion) {
        svgFailed = false
        updateLineMark()
      }
      .task(id: FindKey(version: model.shownVersion, find: find)) { await search() }
  }

  /// Save to Files and the share sheet over the content, and the alert that says a failure.
  private func exporting(_ view: some View) -> some View {
    view
      .fileExporter(
        isPresented: $exporting,
        document: exportedCopy.map { ViewerExportDocument(file: $0) }
          ?? ViewerExportDocument(data: model.body?.bytes ?? Data()),
        contentTypes: [.data], defaultFilename: ViewerPaths.saveName(target.path)
      ) { result in
        discardExportedCopy()
        if case .failure(let error) = result {
          alert = ViewerAlert(title: l.app("viewer.save.failedTitle"), message: error.localizedDescription)
        }
      } onCancellation: {
        discardExportedCopy()
      }
      .sheet(item: $sharedCopy) { copy in
        ViewerShareSheet(url: copy.url) {
          FileDownload.discard(copy.url)
          sharedCopy = nil
        }
      }
      // A failure with the system's own text is a sheet, where that text stays behind Error details as a failure's
      // details do on the desktop, and the sentence stays in view; an alert cannot hold a disclosure, and a second
      // alert raised from the first's button is not reliably shown.
      .alert(
        alert?.title ?? "",
        isPresented: Binding(get: { alert != nil && alert?.details == nil }, set: { _ in alert = nil })
      ) {
        Button(role: .cancel) {
        } label: {
          Text(verbatim: l.shared("error.acknowledge"))
        }
      } message: {
        Text(verbatim: alert?.message ?? "")
      }
      .sheet(item: Binding(get: { alert.flatMap(ViewerSheetFailure.init) }, set: { if $0 == nil { alert = nil } })) {
        failure in
        ViewerFailureSheet(failure: failure) { alert = nil }
      }
  }

  // MARK: Content

  @ViewBuilder
  private var content: some View {
    switch model.content {
    case .loading:
      ViewerLoadingView(name: ViewerPaths.displayedName(target.path), progress: model.progress)
    case .disconnected:
      ContentUnavailableView {
        Label(l.shared("viewer.disconnected"), systemImage: "bolt.horizontal.circle")
      } description: {
        Text(verbatim: l.shared("viewer.disconnected.file.description"))
      }
    case .failed(let failure):
      ContentUnavailableView {
        Label(l.shared("viewer.error"), systemImage: "exclamationmark.circle")
      } description: {
        VStack(spacing: 8) {
          Text(verbatim: failureText(failure))
          // The system's own text stays behind a disclosure, as the failure sheet keeps it.
          if let detail = failureDetail(failure) {
            DisclosureGroup {
              Text(verbatim: detail)
                .font(.footnote.monospaced())
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            } label: {
              Text(verbatim: l.shared("error.diagnostics"))
            }
            .frame(maxWidth: 360)
          }
        }
      }
    case .file(let body, _):
      VStack(spacing: 0) {
        ViewerHeader(
          path: target.path, size: body.size,
          notes: body.notes(highlightLimit: CodeHighlighter.sizeLimit, imageFailed: svgFailed))
        Divider()
        bodyView(body)
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        VStack(spacing: 0) {
          // A file shown in full that is copied whole all the same; the stand-in of a too large one has its own bar.
          if let download, download.isRunning, body.bytes != nil {
            ViewerDownloadBar(name: ViewerPaths.displayedName(target.path), progress: download.progress) {
              download.cancel()
            }
          }
          if find.isOpen, canFind(body) { ViewerFindBar(state: $find) }
        }
      }
    }
  }

  @ViewBuilder
  private func bodyView(_ body: ViewerBody) -> some View {
    switch body {
    case .text(let text, _, _):
      if showsDocument(body) {
        ScrollView {
          MarkdownView(text, imageLoader: imageLoader, onOpenLink: open)
            .padding()
        }
      } else if showsSVGImage(body) {
        SVGImageView(text: text, name: ViewerPaths.displayedName(target.path)) { svgFailed = true }
      } else {
        CodeView(
          text: text, language: CodeLanguage.forFileName(target.path), wrap: wrap,
          highlights: find.isOpen && !find.query.isEmpty ? find.highlights : lineMark.map { [$0] } ?? [],
          currentHighlight: find.isOpen && !find.query.isEmpty ? find.currentHighlight : lineMark == nil ? nil : 0)
      }
    case .image(_, let data, _):
      if let image = PlatformImage(data: data) {
        ZoomableImageView(image: image, name: ViewerPaths.displayedName(target.path))
      } else {
        ContentUnavailableView {
          Label(l.shared("viewer.image.failed"), systemImage: "exclamationmark.circle")
        } description: {
          Text(verbatim: l.shared("viewer.image.failed.summary"))
          Text(verbatim: l.shared("viewer.image.failed.remedy"))
        }
      }
    case .binary(_, let size):
      ContentUnavailableView {
        Label(l.shared("viewer.binary"), systemImage: "doc")
      } description: {
        Text(verbatim: l.size(size))
      } actions: {
        exportButtons
      }
    case .tooLarge(let size):
      ContentUnavailableView {
        Label(l.shared("viewer.tooLarge"), systemImage: "doc")
      } description: {
        if let size { Text(verbatim: l.size(size)) }
      } actions: {
        if let download, download.isRunning {
          ViewerDownloadBar(name: ViewerPaths.displayedName(target.path), progress: download.progress) {
            download.cancel()
          }
        } else {
          exportButtons
        }
      }
    }
  }

  /// The system's own text a failure carries, or the daemon's English text its sentence leaves out for want of words of
  /// the app's own (`Localizer.unwordedText`).
  private func failureDetail(_ failure: ViewerFailure) -> String? {
    if let detail = failure.detail { return detail }
    guard failure.summaryKey(path: target.path) == nil, case .daemon(let error) = failure else { return nil }
    return l.unwordedText(error)
  }

  private func failureText(_ failure: ViewerFailure) -> String {
    if let key = failure.summaryKey(path: target.path) { return l.shared(key) }
    if case .daemon(var error) = failure {
      // A refusal that names no path is about the file shown.
      if error.params["path"]?.isEmpty != false { error.params["path"] = target.path }
      // The system's text is shown apart, so a code that sets it apart is worded by its summary (`richMessageCode`).
      let sentence = l.message(error, summaryFirst: failure.detail != nil)
      guard let remedy = failure.pathLinkRefusalRemedy else { return sentence }
      return [sentence, l.shared(remedy)].joined(separator: l.shared("common.sentenceSeparator"))
    }
    return l.shared("viewer.error")
  }

  // MARK: Markdown

  /// A Markdown file opens as a document, its source a choice away; opened at a line it opens in its source until the
  /// person chooses.
  private func showsDocument(_ body: ViewerBody) -> Bool {
    guard case .text(_, _, let isImageText) = body, !isImageText, ViewerBody.isMarkdownName(target.path) else {
      return false
    }
    return SourceChoice.showsRendered(
      sourceChosen: markdownChoice, openedAtLine: target.line != nil, sourceRemembered: markdownSource)
  }

  // MARK: SVG

  /// An SVG opens as its image, its source a choice away; opened at a line, or once its image failed to draw, it shows
  /// its source.
  private func showsSVGImage(_ body: ViewerBody) -> Bool {
    guard case .text(_, _, true) = body, !svgFailed else { return false }
    return SourceChoice.showsRendered(
      sourceChosen: svgChoice, openedAtLine: target.line != nil, sourceRemembered: svgSource)
  }

  private var imageLoader: @Sendable (String) async -> PlatformImage? {
    DocumentLinks.imageLoader(client: client, target: target)
  }

  /// A link in the document: a project file opens in a viewer of its own, a web address outside the app.
  private func open(_ url: URL) {
    switch DocumentLinks.destination(of: url, from: target) {
    case .file(let file): linked = file
    case .external(let address): openURL(address)
    case nil: break
    }
  }

  // MARK: Find

  private struct FindKey: Hashable {
    var version: String?
    var query: String
    var options: ViewerFindOptions
    var isOpen: Bool

    init(version: String?, find: ViewerFindState) {
      self.version = version
      query = find.query
      options = find.options
      isOpen = find.isOpen
    }
  }

  /// Find searches the text on screen: code, a file shown as plain text, a Markdown file's or an SVG's source; not a
  /// rendered document or an SVG's image.
  private func canFind(_ body: ViewerBody) -> Bool {
    if case .text = body { !showsDocument(body) && !showsSVGImage(body) } else { false }
  }

  private func search() async {
    guard find.isOpen, !find.query.isEmpty, case .text(let text, _, _)? = model.body else {
      find.result = .empty
      find.current = 0
      return
    }
    // Typing pauses before the search runs.
    try? await Task.sleep(for: .milliseconds(200))
    guard !Task.isCancelled else { return }
    let query = find.query
    let options = find.options
    let result = await Task.detached(priority: .userInitiated) {
      ViewerFind.search(text, query: query, options: options)
    }.value
    guard !Task.isCancelled else { return }
    find.result = result
    find.current = 0
  }

  /// Marks the line the viewer was opened at, when the file has it.
  private func updateLineMark() {
    guard let line = target.line, case .text(let text, _, _)? = model.body else {
      lineMark = nil
      return
    }
    lineMark = ViewerLines.range(ofLine: line, in: text)
  }

  // MARK: Toolbar

  /// Find first, the only item that comes and goes as the source choice switches (the document and the image offer
  /// none), so the choice, the steps between files and More keep their place: the change viewer's order after it.
  @ToolbarContentBuilder
  private var toolbar: some ToolbarContent {
    ToolbarItemGroup(placement: .primaryAction) {
      if let body = model.body {
        if canFind(body) {
          Button {
            find.isOpen.toggle()
          } label: {
            Label(
              l.shared(find.isOpen ? "viewer.find.close" : "viewer.find"),
              systemImage: find.isOpen ? "magnifyingglass.circle.fill" : "magnifyingglass")
          }
        }
        if case .text(_, _, false) = body, ViewerBody.isMarkdownName(target.path) {
          let document = showsDocument(body)
          SourceChoiceButton(kind: .markdown, showsRendered: document) {
            markdownChoice = document
            markdownSource = document
          }
        }
        if case .text(_, _, true) = body, !svgFailed {
          let image = showsSVGImage(body)
          SourceChoiceButton(kind: .svg, showsRendered: image) {
            svgChoice = image
            svgSource = image
          }
        }
      }
      if let around = neighbours?(target.path) {
        Button {
          show(around.previous)
        } label: {
          Image(systemName: "chevron.up")
        }
        .disabled(around.previous == nil)
        .accessibilityLabel(l.shared("viewer.previous"))
        Button {
          show(around.next)
        } label: {
          Image(systemName: "chevron.down")
        }
        .disabled(around.next == nil)
        .accessibilityLabel(l.shared("viewer.next"))
      }
      if let body = model.body {
        Menu {
          if case .text = body, !showsDocument(body), !showsSVGImage(body) {
            Toggle(isOn: $wrap) { Text(verbatim: l.shared("viewer.wrap")) }
          }
          if case .text(let text, _, _) = body, composerInput != nil {
            // Quote into the composer of the session the screen shows, from a part of the text chosen in a sheet.
            Button {
              quoting = QuotedFile(text: text)
            } label: {
              Label(l.shared("common.quote"), systemImage: "text.quote")
            }
          }
          exportButtons
          Button {
            copyPath()
          } label: {
            Label(l.shared("common.copyPath"), systemImage: "doc.on.doc")
          }
        } label: {
          Label(l.app("common.more"), systemImage: "ellipsis.circle")
        }
      }
    }
  }

  /// Save to Files and Share: for a file read whole, from the bytes in hand; for a live file that is not (too large to
  /// be shown, or read without all its bytes), from a copy made in parts first.
  @ViewBuilder
  private var exportButtons: some View {
    if let body = model.body {
      if body.holdsWholeFile, let data = body.bytes {
        Button {
          exporting = true
        } label: {
          Label(l.app("viewer.save"), systemImage: "square.and.arrow.down")
        }
        ShareLink(
          item: ViewerSharedFile(name: ViewerPaths.saveName(target.path), data: data),
          preview: SharePreview(ViewerPaths.saveName(target.path))
        ) {
          Label(l.app("viewer.share"), systemImage: "square.and.arrow.up")
        }
      } else if let download {
        Button {
          Task { await copy(.save) }
        } label: {
          Label(l.app("viewer.save"), systemImage: "square.and.arrow.down")
        }
        .disabled(download.isRunning)
        Button {
          Task { await copy(.share) }
        } label: {
          Label(l.app("viewer.share"), systemImage: "square.and.arrow.up")
        }
        .disabled(download.isRunning)
      }
    }
  }

  private enum CopyPurpose {
    case save
    case share
  }

  /// Copies the live file in parts, then hands the copy to the exporter or the share sheet. A cancel says nothing; any
  /// other failure is shown in the failure sheet over the viewer.
  private func copy(_ purpose: CopyPurpose) async {
    guard let download else { return }
    do throws(FileDownloadFailure) {
      let url = try await download.start()
      switch purpose {
      case .save:
        exportedCopy = url
        exporting = true
      case .share:
        sharedCopy = ViewerSharedCopy(url: url)
      }
    } catch .cancelled {
      return
    } catch {
      let message = DownloadFailureMessage(error)
      alert = ViewerAlert(
        title: l.shared("viewer.download.failedTitle"), message: downloadFailureText(message),
        details: message?.details ?? message.flatMap(unwordedText))
    }
  }

  /// The daemon's English text a refusal's sentence leaves out for want of words of the app's own, behind Error
  /// details.
  private func unwordedText(_ message: DownloadFailureMessage) -> String? {
    guard case .daemon(let error) = message.sentence else { return nil }
    return l.unwordedText(error)
  }

  /// The desktop's words for a failed download: the sentence and its remedy; what the system said is the failure
  /// sheet's Error details.
  private func downloadFailureText(_ message: DownloadFailureMessage?) -> String {
    guard let message else { return "" }
    var parts: [String] = []
    switch message.sentence {
    case .key(let key): parts.append(l.shared(key))
    case .daemon(let error): parts.append(l.message(error))
    }
    if let remedy = message.remedy {
      // The connection remedy names the connection banner's Retry.
      let retry = l.shared("connection.retry")
      parts.append(remedy == "error.recovery.connection" ? l.shared(remedy, retry) : l.shared(remedy))
    }
    return parts.joined(separator: "\n\n")
  }

  private func discardExportedCopy() {
    if let url = exportedCopy { FileDownload.discard(url) }
    exportedCopy = nil
  }

  // MARK: Moving between files

  private func show(_ path: String?) {
    guard let path else { return }
    move?(FileTarget(project: target.project, worktree: target.worktree, path: path, fromTree: true))
  }

  /// Left and Right of a hardware keyboard move to the previous and next file, mirrored under a right-to-left language;
  /// they do nothing while a modifier is held.
  private func moveWithKey(_ press: KeyPress) -> KeyPress.Result {
    guard let around = neighbours?(target.path), press.modifiers.isEmpty else { return .ignored }
    let leading = (press.key == .leftArrow) == (layoutDirection == .leftToRight)
    show(leading ? around.previous : around.next)
    return .handled
  }

  private func copyPath() {
    #if canImport(UIKit)
      UIPasteboard.general.string = WirePath.displayed(target.path)
    #endif
    toasts?.show(kind: "common.pathCopied", l.shared("common.pathCopied"))
  }
}

/// A file being read: a spinner until the first part of a large file arrives, then a determinate progress bar with how
/// much has arrived of the whole.
private struct ViewerLoadingView: View {
  var name: String
  var progress: BrowseProgress?
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(spacing: 12) {
      if let progress {
        ProgressView(value: progress.fraction) {
          Text(verbatim: l.app("viewer.opening", l.isolated(name)))
        } currentValueLabel: {
          Text(
            verbatim: l.shared(
              "viewer.download.progress", l.size(progress.received),
              l.size(progress.total)))
        }
        .frame(maxWidth: 320)
      } else {
        ProgressView()
        Text(verbatim: l.shared("viewer.loading"))
          .foregroundStyle(.secondary)
      }
    }
    .padding()
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityElement(children: .combine)
  }
}

/// A failure that carries the system's own text, as the viewer's failure sheet shows it: its title and sentence, and
/// the text behind Error details.
private struct ViewerSheetFailure: Identifiable {
  /// The alert's own, so the sheet keeps one failure as it is shown and dismissed.
  let id: UUID
  let title: String
  let message: String
  let details: String

  /// The failure of `alert`, nil for one with no system text, which is an alert.
  init?(_ alert: ViewerAlert) {
    guard let details = alert.details else { return nil }
    id = alert.id
    title = alert.title
    message = alert.message
    self.details = details
  }
}

/// A failure that carries the system's own text: its title and sentence, the text behind Error details, and the button
/// that dismisses it. Like the error alert it stands for, it stays until dismissed on purpose.
private struct ViewerFailureSheet: View {
  let failure: ViewerSheetFailure
  let dismiss: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(verbatim: failure.message)
          DisclosureGroup {
            Text(verbatim: failure.details)
              .font(.footnote.monospaced())
              .foregroundStyle(.secondary)
              .textSelection(.enabled)
          } label: {
            Text(verbatim: l.shared("error.diagnostics"))
          }
        }
      }
      .navigationTitle(Text(verbatim: failure.title))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(action: dismiss) {
            Text(verbatim: l.shared("error.acknowledge"))
          }
        }
      }
    }
    .presentationDetents([.medium, .large])
    .interactiveDismissDisabled()
  }
}

/// A failure raised over the viewer: an alert, or the failure sheet where it carries the system's own text.
private struct ViewerAlert {
  let id = UUID()
  var title: String
  var message: String
  /// The system's own text, behind Error details; nil with none.
  var details: String? = nil
}

/// A file being copied in parts: a progress bar named for it, how much has arrived of its size (or that the size is not
/// known until the first part has), and Cancel.
private struct ViewerDownloadBar: View {
  var name: String
  var progress: BrowseProgress?
  var cancel: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(spacing: 8) {
      ProgressView(value: progress?.fraction) {
        Text(verbatim: l.shared("viewer.download.label", l.isolated(name)))
      } currentValueLabel: {
        if let progress {
          Text(
            verbatim: l.shared(
              "viewer.download.progress", l.size(progress.received),
              l.size(progress.total)))
        } else {
          Text(verbatim: l.shared("viewer.download.sizeUnknown"))
        }
      }
      Button(role: .cancel) {
        cancel()
      } label: {
        Text(verbatim: l.shared("common.cancel"))
      }
    }
    .padding()
    .frame(maxWidth: 320)
    .accessibilityElement(children: .contain)
  }
}

/// A file's text whose part to quote is being chosen.
private struct QuotedFile: Identifiable {
  let id = UUID()
  var text: String
}
