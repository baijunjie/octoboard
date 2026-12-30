import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Files mode: the project's folder tree, or, while the name filter has text, the files whose names match.
struct FilesTreeView: View {
  let client: DeviceClient
  @Bindable var model: FilesModel
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(spacing: 0) {
      if model.filterVisible { FilterField(model: model) }
      content
    }
  }

  @ViewBuilder
  private var content: some View {
    if model.isFiltering, let matches = model.matches {
      MatchesList(client: client, model: model, matches: matches, open: open)
    } else if let root = model.tree.root {
      switch root.phase {
      case .loading:
        Color.clear.loadingToast(l.shared("browser.loading"))
      case .failed(let failure):
        FailureView(title: l.shared("browser.error.root"), failure: failure) {
          Task { await model.refresh(askedByPerson: true) }
        }
      case .loaded:
        if root.nodes.isEmpty {
          EmptyStateView(
            lucide: .folderX, title: Text(verbatim: l.shared("browser.empty")),
            message: Text(verbatim: l.emptyMessage("browser.folder")))
        } else {
          TreeList(client: client, model: model, root: root, open: open)
        }
      }
    } else {
      Color.clear.loadingToast(l.shared("browser.loading"))
    }
  }
}

/// The filter field below the header with the include-ignored toggle and the mark of an incomplete search.
private struct FilterField: View {
  @Bindable var model: FilesModel
  @Environment(\.localizer) private var l
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 6) {
      HStack(spacing: 6) {
        LucideIcon.search.view(size: 17).foregroundStyle(.secondary)
        TextField(
          l.shared("browser.filter.label"),
          text: Binding(get: { model.filterText }, set: { model.setFilter($0) })
        )
        .fieldName(l.shared("browser.filter.label"))
        .plainTextInput()
        .focused($focused)
        .submitLabel(.search)
        if model.matches?.complete == false, model.matches?.phase == .loaded {
          WarningMark(title: l.shared("browser.filter.partial"), message: l.shared("browser.filter.partial.details"))
        }
        if !model.filterText.isEmpty {
          Button {
            model.setFilter("")
          } label: {
            LucideIcon.x.actionIcon(size: 17).touchTarget()
          }
          .buttonStyle(.plain)
          .accessibilityLabel(l.shared("common.clear"))
        }
      }
      .padding(8)
      .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 8))
      Button {
        model.setIncludeIgnored(!model.includeIgnored)
      } label: {
        (model.includeIgnored ? LucideIcon.fileSearch : .fileX).actionIcon()
          .frame(width: 32, height: 32)
          .touchTarget()
      }
      .accessibilityLabel(
        l.shared(model.includeIgnored ? "browser.filter.excludeIgnored" : "browser.filter.includeIgnored"))
    }
    .padding(.horizontal, 8)
    .padding(.bottom, 6)
    .onAppear { focused = true }
  }
}

/// A row's menu: Find in folder for a folder and Add as context where the selected session's composer takes it, then
/// Copy relative path and Copy absolute path (`docs/product/project-pane.md`).
private struct RowMenu: ViewModifier {
  let model: FilesModel
  var path: String
  var isFolder: Bool
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts
  var reveal = ComposerReveal()
  @Environment(\.composerInput) private var composerInput

  func body(content: Content) -> some View {
    // Anchor the lift to the visible row. A List cell can extend under the split's sidebar.
    HStack(spacing: 0) {
      content
        .frame(maxWidth: .infinity, alignment: .leading)
        .contextMenu {
          actions
        } preview: {
          // The system magnifies a full-width row past the divider. Keep the preview independent of tree depth.
          let name = FilePaths.displayed(FilePaths.baseName(path))
          HStack(spacing: 6) {
            (isFolder ? LucideIcon.folder : FileIcon.symbol(forFile: name)).view(size: 18)
            Text(verbatim: name).lineLimit(2).truncationMode(.middle)
          }
          .padding(.horizontal, 12)
          .frame(maxWidth: PanelColumns.minimumPanel, minHeight: touchTargetSide, alignment: .leading)
        }
    }
  }

  @ViewBuilder private var actions: some View {
    if isFolder {
      Button {
        open(.search(directory: path))
      } label: {
        Label(l.shared("contentSearch.findInDirectory"), lucide: .textSearch)
      }
    }
    if let composerInput {
      Button {
        composerInput.addContext(FilePaths.displayed(path), announcing: l.app("composer.addedToMessage"))
        reveal(composerInput.composer, focus: false)
      } label: {
        Label(l.shared("browser.addAsContext"), lucide: .messageSquarePlus)
      }
    }
    if isFolder || composerInput != nil { Divider() }
    Button {
      copyToPasteboard(FilePaths.displayed(path))
      toasts?.success(kind: "path-copied", l.shared("common.pathCopied"))
    } label: {
      Label(l.shared("common.copyRelativePath"), lucide: .copy)
    }
    if let root = model.source.info?.resolvedRoot {
      Button {
        copyToPasteboard(FilePaths.absolute(root: root, path: path))
        toasts?.success(kind: "path-copied", l.shared("common.pathCopied"))
      } label: {
        Label(l.shared("common.copyAbsolutePath"), lucide: .copy)
      }
    }
  }
}

extension View {
  fileprivate func rowMenu(
    _ model: FilesModel, path: String, isFolder: Bool, open: @escaping (FilesRoute) -> Void
  ) -> some View {
    modifier(RowMenu(model: model, path: path, isFolder: isFolder, open: open))
  }
}

/// The folder tree: one row per entry of every open folder, each folder read when first opened.
private struct TreeList: View {
  let client: DeviceClient
  let model: FilesModel
  let root: DirectoryListing
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let rows = model.tree.rows(selected: model.selected)
    List {
      if !root.complete {
        HStack(spacing: 6) {
          WarningMark(title: l.shared("browser.partial"), message: l.shared("browser.partial"))
          Text(verbatim: l.shared("browser.partial")).font(.footnote).foregroundStyle(.secondary)
        }
        .listRowSeparator(.hidden)
      }
      ForEach(rows) { row in
        switch row.kind {
        case .node(let node):
          nodeRow(node, depth: row.depth)
        case .loading:
          HStack(spacing: 8) {
            LoadingIndicator()
            Text(verbatim: l.shared("browser.tree.loading")).foregroundStyle(.secondary)
          }
          .font(.subheadline)
          .padding(.leading, indent(row.depth))
          .listRowSeparator(.hidden)
        case .empty:
          Text(verbatim: l.shared("browser.tree.empty"))
            .font(.subheadline).foregroundStyle(.secondary)
            .padding(.leading, indent(row.depth))
            .listRowSeparator(.hidden)
        case .missing(let path, let removed):
          missingRow(path, removed: removed, depth: row.depth)
        }
      }
    }
    .scrollEdgeFade()
    .listStyle(.plain)
    // Rows stand next to each other, so each is the 44 pt a finger needs rather than reaching into its neighbours.
    .environment(\.defaultMinListRowHeight, touchTargetSide)
    .refreshable { await model.refresh(askedByPerson: true) }
  }

  private func indent(_ depth: Int) -> CGFloat { 22 + CGFloat(depth) * 16 }

  @ViewBuilder
  private func nodeRow(_ node: FileNode, depth: Int) -> some View {
    let listing = model.tree.listings[node.path]
    let isOpen = model.tree.isOpen(node.path)
    Group {
      if node.isFolder {
        // The folder's marks stand beside its button, not in its label, so VoiceOver reaches them as elements.
        HStack(spacing: 6) {
          Button {
            model.toggle(node.path)
          } label: {
            HStack(spacing: 6) {
              DisclosureChevron(expanded: isOpen).frame(width: 14)
              label(node)
            }
          }
          .accessibilityLabel(accessibilityName(node))
          .accessibilityExpanded(isOpen)
          marks(for: node, listing: listing)
        }
      } else if node.isOpenable {
        Button {
          open(.file(FileTarget(project: model.project, path: node.path, fromTree: true)))
        } label: {
          HStack(spacing: 6) {
            Color.clear.frame(width: 14, height: 1)
            label(node)
          }
        }
        .accessibilityLabel(accessibilityName(node))
      } else {
        HStack(spacing: 6) {
          Color.clear.frame(width: 14, height: 1)
          label(node)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityName(node))
      }
    }
    .buttonStyle(.plain)
    .padding(.leading, CGFloat(depth) * 16)
    .opacity(node.ignored ? 0.55 : 1)
    .rowMenu(model, path: node.path, isFolder: node.isFolder, open: open)
    .listRowSeparator(.hidden)
    .listRowInsets(EdgeInsets(top: 2, leading: 10, bottom: 2, trailing: 10))
    .listRowBackground(node.path == model.selected ? Color.accentColor.opacity(0.12) : nil)
  }

  /// The selected file where its folder no longer lists it: struck through and marked removed or not listed, still
  /// opening in the viewer, which says why it cannot be read.
  private func missingRow(_ path: String, removed: Bool, depth: Int) -> some View {
    let name = FilePaths.displayed(String(path.split(separator: "/").last ?? ""))
    return Button {
      open(.file(FileTarget(project: model.project, path: path, fromTree: true)))
    } label: {
      HStack(spacing: 6) {
        Color.clear.frame(width: 14, height: 1)
        LucideIcon.fileQuestion.view(size: 18).foregroundStyle(.secondary).frame(width: 20)
        Text(verbatim: name).strikethrough().foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
        Text(verbatim: l.shared(removed ? "browser.tree.removed" : "browser.tree.unlisted"))
          .font(.caption).foregroundStyle(.secondary)
        Spacer(minLength: 0)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .padding(.leading, CGFloat(depth) * 16)
    .listRowSeparator(.hidden)
    .listRowInsets(EdgeInsets(top: 2, leading: 10, bottom: 2, trailing: 10))
    .listRowBackground(Color.accentColor.opacity(0.12))
    .accessibilityLabel(l.shared(removed ? "browser.tree.row.removed" : "browser.tree.row.unlisted", l.isolated(name)))
  }

  private func label(_ node: FileNode) -> some View {
    HStack(spacing: 6) {
      FileIcon.symbol(for: node, expanded: model.tree.isOpen(node.path)).view(size: 18)
        .foregroundStyle(node.isFolder ? Color.primary : .secondary).frame(width: 20)
      Text(verbatim: node.name).lineLimit(1).truncationMode(.middle)
      Spacer(minLength: 0)
    }
    .contentShape(Rectangle())
  }

  private func accessibilityName(_ node: FileNode) -> String {
    let selected = node.path == model.selected
    if node.ignored {
      return l.shared(selected ? "browser.tree.row.selectedIgnored" : "browser.tree.row.ignored", l.isolated(node.name))
    }
    return selected ? l.shared("browser.tree.row.selected", l.isolated(node.name)) : node.name
  }

  @ViewBuilder
  private func marks(for node: FileNode, listing: DirectoryListing?) -> some View {
    if let failure = listing?.failure, model.tree.isExpanded(node.path) {
      FailureMark(title: l.shared("browser.tree.errorLabel"), failure: failure) {
        Task { await model.list(node.path, askedByPerson: true) }
      }
    } else if listing?.phase == .loaded, listing?.complete == false {
      WarningMark(title: l.shared("browser.partial"), message: l.shared("browser.partial"))
    }
  }
}

/// The files whose names match the filter, as a tree of the folders leading to them.
private struct MatchesList: View {
  let client: DeviceClient
  let model: FilesModel
  let matches: FileMatches
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    switch matches.phase {
    case .searching:
      Color.clear.loadingToast(l.shared("browser.filter.searching"))
    case .failed(let failure):
      FailureView(title: l.shared("browser.filter.error"), failure: failure) {
        Task { await model.searchNames() }
      }
    case .loaded:
      if matches.paths.isEmpty {
        EmptyStateView(
          lucide: .searchX, title: Text(verbatim: l.shared("browser.filter.noMatch")),
          message: Text(verbatim: l.emptyMessage("search.noMatch")))
      } else {
        List(matches.rows(folded: model.foldedMatches)) { row in
          Group {
            if row.isFolder {
              Button {
                if model.foldedMatches.contains(row.path) {
                  model.foldedMatches.remove(row.path)
                } else {
                  model.foldedMatches.insert(row.path)
                }
              } label: {
                rowLabel(row, symbol: row.isOpen ? .folderOpen : .folder, expanded: row.isOpen)
              }
              .accessibilityExpanded(row.isOpen)
            } else {
              Button {
                open(.file(FileTarget(project: model.project, path: row.path, fromTree: true)))
              } label: {
                rowLabel(row, symbol: FileIcon.symbol(forFile: row.name), expanded: nil)
              }
            }
          }
          .buttonStyle(.plain)
          .padding(.leading, CGFloat(row.depth) * 16)
          .opacity(row.ignored ? 0.55 : 1)
          .rowMenu(model, path: row.path, isFolder: row.isFolder, open: open)
          .listRowSeparator(.hidden)
          .listRowInsets(EdgeInsets(top: 2, leading: 10, bottom: 2, trailing: 10))
        }
        .scrollEdgeFade()
        .listStyle(.plain)
      }
    }
  }

  /// A row's label; `expanded` is a folder's state, nil for a file.
  private func rowLabel(_ row: FileMatchRow, symbol: LucideIcon, expanded: Bool?) -> some View {
    HStack(spacing: 6) {
      if let expanded {
        DisclosureChevron(expanded: expanded).frame(width: 14)
      } else {
        Color.clear.frame(width: 14, height: 1)
      }
      symbol.view(size: 18).foregroundStyle(row.isFolder ? Color.primary : .secondary).frame(width: 20)
      Text(verbatim: row.name).lineLimit(1).truncationMode(.middle)
      Spacer(minLength: 0)
    }
    .contentShape(Rectangle())
  }
}
