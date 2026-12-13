import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The Git mode: the branch selector, what the list is made of, and the changes of the branch in sections ("The change
/// list" in `docs/product/project-pane-git-change-list.md`). A row opens the change in the viewer.
struct GitChangesView: View {
  let client: DeviceClient
  @Bindable var model: GitModel
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(spacing: 0) {
      if model.filterVisible { filterField }
      switch model.source.state {
      case .loading:
        LoadingLine(text: l.shared("git.loading")).frame(maxHeight: .infinity, alignment: .top)
      case .failed(let failure):
        FailureView(title: l.shared("git.error.source"), failure: failure) {
          Task { await model.refresh(askedByPerson: true) }
        }
      case .loaded(let info):
        if info.git == nil {
          unavailable(info)
        } else {
          ChangeListView(client: client, model: model, open: open)
        }
      }
    }
  }

  private var filterField: some View {
    HStack(spacing: 6) {
      Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
      TextField(l.shared("git.filter.label"), text: $model.filterText)
        .fieldName(l.shared("git.filter.label"))
        .plainTextInput()
      if !model.filterText.isEmpty {
        Button {
          model.filterText = ""
        } label: {
          Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary).touchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(l.shared("common.clear"))
      }
    }
    .padding(8)
    .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 8))
    .padding(.horizontal, 8)
    .padding(.bottom, 6)
  }

  @ViewBuilder
  private func unavailable(_ info: ControlOutput.ProjectSourceInfo) -> some View {
    if let error = info.gitError {
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("git.unavailable"))
        } icon: {
          Image(systemName: "exclamationmark.triangle")
        }
      } description: {
        Text(verbatim: error)
      } actions: {
        if GitRetry.isGitMissing(info.gitErrorCode) {
          Button {
            Task { await model.refresh(askedByPerson: true) }
          } label: {
            Text(verbatim: l.shared("error.tryAgain"))
          }
          .buttonStyle(.bordered)
        }
      }
    } else {
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("git.notARepository"))
        } icon: {
          Image(systemName: "arrow.triangle.branch")
        }
      }
    }
  }
}

/// The branch selector over the change list.
private struct ChangeListView: View {
  let client: DeviceClient
  @Bindable var model: GitModel
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    let scope = model.scope
    let shown = model.shownItems
    List {
      Section {
        BranchSelector(model: model, scope: scope)
        WorktreeLine(model: model, scope: scope)
        notices(scope)
        if let failure = model.uncommittedFailure {
          uncommittedFailure(failure)
        }
        bodyRows(scope: scope, shown: shown)
      }
      .listSectionSeparator(.hidden)
      if scope.branch != nil {
        ForEach(ChangeSectionGroup.groups(shown, kept: keptSections(scope))) { group in
          Section {
            if !model.collapsedSections.contains(group.section) { rows(for: group) }
          } header: {
            SectionHeading(model: model, group: group)
          }
        }
      }
    }
    .listStyle(.plain)
    .refreshable { await model.refresh(askedByPerson: true) }
  }

  /// The sections that keep their heading with no rows: Committed while its grouping control is available or its
  /// comparison failed.
  private func keptSections(_ scope: GitScope) -> Set<ChangeSection> {
    (model.hasCommits || model.comparisonFailure != nil || model.commitsFailure != nil) && model.filterText.isEmpty
      ? [.committed] : []
  }

  @ViewBuilder
  private func bodyRows(scope: GitScope, shown: [ChangeItem]) -> some View {
    if model.branches == nil, model.branchesFailure == nil {
      LoadingLine(text: l.shared("git.loading"))
    } else if let failure = model.branchesFailure, model.branches == nil {
      FailureView(title: l.shared("git.branch.branchesFailed"), failure: failure) {
        Task { await model.refresh(askedByPerson: true) }
      }
    } else if scope.branch == nil {
      ContentUnavailableView {
        Label {
          Text(
            verbatim: l.shared(
              model.branches?.branches.isEmpty == true ? "git.branch.noBranches" : "git.changes.prompt"))
        } icon: {
          Image(systemName: "arrow.triangle.branch")
        }
      } description: {
        if model.branches?.branches.isEmpty != true {
          Text(verbatim: l.shared("git.changes.prompt.description"))
        }
      }
    } else if nothingYet(scope) {
      LoadingLine(text: l.shared("git.loading"))
    } else if shown.isEmpty, model.items.isEmpty, keptSections(scope).isEmpty, !failedAll {
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("git.changes.empty"))
        } icon: {
          Image(systemName: "checkmark.circle")
        }
      }
    } else if shown.isEmpty, !model.items.isEmpty {
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("git.filter.noMatch"))
        } icon: {
          Image(systemName: "magnifyingglass")
        }
      }
    }
  }

  /// Whether nothing is listed yet and some part is still being read.
  private func nothingYet(_ scope: GitScope) -> Bool {
    guard model.items.isEmpty else { return false }
    return model.uncommittedLoading || model.comparisonLoading || model.commitsLoading
      || (scope.holder != nil && model.uncommitted == nil && model.uncommittedFailure == nil)
      || (scope.committed != .none && scope.committed != .noBase && model.comparison == nil
        && model.comparisonFailure == nil)
  }

  private var failedAll: Bool {
    model.uncommittedFailure != nil || model.comparisonFailure != nil || model.commitsFailure != nil
  }

  @ViewBuilder
  private func notices(_ scope: GitScope) -> some View {
    if scope.branch != nil {
      if scope.holder?.head == nil, scope.holder != nil {
        line(l.shared("git.changes.unborn"))
      }
      switch scope.committed {
      case .noBase:
        line(l.shared("git.changes.noBase"))
      case .compare(let base, let kind, let branch):
        if kind == .empty { line(l.shared("git.changes.noRemote", l.isolated(FilePaths.displayed(branch)))) }
        if let comparison = model.comparison {
          if kind != .empty {
            HStack(spacing: 6) {
              Text(
                verbatim: l.shared(
                  "git.changes.base", l.isolated(FilePaths.displayed(comparison.left.branch)),
                  l.isolated(shortCommit(comparison.base)),
                  l.isolated(shortCommit(comparison.right.commit)))
              )
              .font(.footnote).foregroundStyle(.secondary)
              if let gone = model.goneBranches.first {
                WarningMark(
                  title: l.shared("git.branch.deletedMark", l.isolated(FilePaths.displayed(gone))),
                  message: l.shared("git.branch.deleted", l.isolated(FilePaths.displayed(gone))))
              }
            }
            .listRowSeparator(.hidden)
          }
          if model.commitsLoading { line(l.shared("git.changes.listingCommits")) }
        } else if model.comparisonLoading, kind != .empty {
          line(l.shared("git.changes.comparing", l.isolated(FilePaths.displayed(base))))
        }
      case .none:
        EmptyView()
      }
    }
  }

  private func line(_ text: String) -> some View {
    Text(verbatim: text).font(.footnote).foregroundStyle(.secondary).listRowSeparator(.hidden)
  }

  private func uncommittedFailure(_ failure: BrowseFailure) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Label {
        Text(verbatim: l.shared("git.error.list")).font(.subheadline.weight(.semibold))
      } icon: {
        Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
      }
      Text(verbatim: failure.isChanging ? l.shared("git.error.changing") : l.failureText(failure))
        .font(.footnote).foregroundStyle(.secondary)
      if !failure.isChanging { FailureDetails(l.failureDetail(failure))?.font(.footnote) }
      Button {
        Task { await model.refresh(askedByPerson: true) }
      } label: {
        Text(verbatim: l.shared("error.tryAgain"))
      }
      .buttonStyle(.bordered)
    }
    .listRowSeparator(.hidden)
  }

  @ViewBuilder
  private func rows(for group: ChangeSectionGroup) -> some View {
    if group.section == .committed, model.byCommit, model.hasCommits {
      ForEach(group.commits) { commit in
        CommitRow(model: model, group: commit)
        if !model.collapsedCommits.contains(commit.commit.commit) {
          changeRows(scope: ChangeTree.commitScope(commit.commit.commit), items: commit.items, depth: 1)
        }
      }
    } else {
      changeRows(scope: group.section.rawValue, items: group.items, depth: 0)
    }
  }

  /// A scope's changes, one row each or, grouped by folder, under their folders; `depth` is how far the scope itself is
  /// indented (under a commit's row).
  @ViewBuilder
  private func changeRows(scope: String, items: [ChangeItem], depth: Int) -> some View {
    if model.byFolder {
      ForEach(ChangeTree.rows(ChangeTree.nodes(scope: scope, items: items), collapsed: model.collapsedFolders)) { row in
        switch row.kind {
        case .folder(let folder, let open):
          FolderRow(model: model, folder: folder, open: open, depth: depth + row.depth)
        case .change(let item):
          ChangeRow(model: model, item: item, open: open, depth: depth + row.depth, grouped: true)
        }
      }
    } else {
      ForEach(items) { item in
        ChangeRow(model: model, item: item, open: open, depth: depth, grouped: false)
      }
    }
  }
}

/// The Branch selector: the branch shown with the first seven characters of its commit, every local branch on offer,
/// and a button that copies the branch's name.
private struct BranchSelector: View {
  @Bindable var model: GitModel
  var scope: GitScope
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    HStack(spacing: 8) {
      Text(verbatim: l.shared("git.changes.branch")).font(.footnote).foregroundStyle(.secondary)
      Menu {
        Picker(
          l.shared("git.changes.branch"),
          selection: Binding(
            get: { scope.branch ?? "" },
            set: { model.choose($0 == scope.ownBranch && model.chosen == nil ? nil : $0) })
        ) {
          ForEach(model.branches?.branches ?? [], id: \.name) { branch in
            Text(verbatim: "\(FilePaths.displayed(branch.name))  \(shortCommit(branch.commit))").tag(branch.name)
          }
        }
      } label: {
        HStack(spacing: 4) {
          Image(systemName: "arrow.triangle.branch")
          if let branch = scope.branch {
            Text(verbatim: FilePaths.displayed(branch)).lineLimit(1).truncationMode(.middle)
          } else if model.branches == nil {
            Text(verbatim: l.shared("git.loading")).foregroundStyle(.secondary)
          } else {
            Text(verbatim: l.shared("git.branch.choose")).foregroundStyle(.secondary)
          }
          Image(systemName: "chevron.up.chevron.down").font(.caption2).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 8))
        .touchTarget()
      }
      .disabled(model.branches == nil || model.branches?.branches.isEmpty == true)
      if let branch = scope.branch {
        Button {
          copyToPasteboard(FilePaths.displayed(branch))
          toasts?.show(kind: "branch-copied", l.shared("common.copied"))
        } label: {
          Image(systemName: "doc.on.doc").frame(width: 32, height: 32).touchTarget()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(l.shared("git.changes.copyBranch"))
      }
      Spacer(minLength: 0)
      if let failure = model.branchesFailure, model.branches != nil {
        FailureMark(title: l.shared("git.branch.branchesFailed"), failure: failure) {
          Task { await model.refresh(askedByPerson: true) }
        }
      }
    }
    .listRowSeparator(.hidden)
  }
}

/// The line naming the worktree the uncommitted changes are read from, when it is not the project's own or something
/// is to be said of it.
private struct WorktreeLine: View {
  var model: GitModel
  var scope: GitScope
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    if let holder = scope.holder {
      let cut = model.uncommitted?.complete == false
      let missing = holder.scopePresent ? nil : holder.scopeCause
      if scope.holderID != nil || cut || !holder.scopePresent {
        HStack(spacing: 6) {
          Text(
            verbatim: l.shared("git.changes.worktree", l.isolated(FilePaths.displayed(FilePaths.baseName(holder.root))))
          )
          .font(.footnote).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
          Button {
            copyToPasteboard(FilePaths.displayed(holder.root))
            toasts?.show(kind: "worktree-copied", l.shared("common.copied"))
          } label: {
            Image(systemName: "doc.on.doc").font(.footnote).touchTarget()
          }
          .buttonStyle(.plain)
          .accessibilityLabel(l.shared("git.changes.copyWorktreePath"))
          if cut || !holder.scopePresent {
            WarningMark(
              title: markTitle(cut: cut, missing: !holder.scopePresent), message: markText(cut: cut, cause: missing))
          }
        }
        .listRowSeparator(.hidden)
      }
    }
  }

  private func markTitle(cut: Bool, missing: Bool) -> String {
    if cut && missing { return l.shared("git.changes.cutAndScope") }
    return l.shared(cut ? "git.changes.cut.uncommitted" : "git.changes.scope.mark")
  }

  private func markText(cut: Bool, cause: String?) -> String {
    var parts: [String] = []
    if cut {
      parts.append(l.shared("git.changes.cut.uncommittedReason"))
      parts.append(l.shared("git.changes.cut.uncommittedRemedy", l.isolated(".gitignore")))
    }
    if cut || cause != nil || !(scope.holder?.scopePresent ?? true) {
      switch cause {
      case "link": parts += [l.shared("git.changes.scope.link"), l.shared("git.changes.scope.linkRemedy")]
      case "not_a_directory":
        parts += [l.shared("git.changes.scope.notFolder"), l.shared("git.changes.scope.notFolderRemedy")]
      case "permission_denied":
        parts += [l.shared("git.changes.scope.denied"), l.shared("git.changes.scope.deniedRemedy")]
      case "other": parts += [l.shared("git.changes.scope.unreadable"), l.shared("git.changes.scope.unreadableRemedy")]
      case nil where scope.holder?.scopePresent ?? true: break
      default: parts += [l.shared("git.changes.scope.missing"), l.shared("git.changes.scope.missingRemedy")]
      }
    }
    return l.sentences(parts)
  }
}

/// A section's heading: its name and count, folding the section when pressed; Committed adds its grouping controls.
private struct SectionHeading: View {
  @Bindable var model: GitModel
  var group: ChangeSectionGroup
  @Environment(\.localizer) private var l

  var body: some View {
    let folded = model.collapsedSections.contains(group.section)
    HStack(spacing: 6) {
      Button {
        if folded {
          model.collapsedSections.remove(group.section)
        } else {
          model.collapsedSections.insert(group.section)
        }
      } label: {
        HStack(spacing: 6) {
          DisclosureChevron(expanded: !folded).frame(width: 12)
          Text(verbatim: l.shared(group.section.headingKey)).font(.subheadline.weight(.semibold))
          Text(verbatim: count).font(.subheadline).foregroundStyle(.secondary)
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(.isHeader)
      .accessibilityExpanded(!folded)
      if group.section == .committed { committedControls }
    }
    .padding(.vertical, 4)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.background)
  }

  private var count: String {
    if group.section == .committed, model.byCommit, !group.commits.isEmpty {
      return l.shared("git.group.countWithCommits", l.number(group.items.count), l.number(group.commits.count))
    }
    return l.number(group.items.count)
  }

  @ViewBuilder
  private var committedControls: some View {
    if let failure = model.comparisonFailure {
      FailureMark(title: l.shared("git.changes.compareFailed"), failure: failure) {
        Task { await model.refresh(askedByPerson: true) }
      }
    } else if let failure = model.commitsFailure {
      FailureMark(title: l.shared("git.changes.commitsFailed"), failure: failure) {
        Task { await model.refresh(askedByPerson: true) }
      }
    } else if let comparison = model.comparison, !comparison.complete || partialCommits != nil {
      WarningMark(title: l.shared("git.changes.cut.committed"), message: partialText)
    }
    if model.hasCommits {
      if model.byCommit {
        let anyOpen = group.commits.contains { !model.collapsedCommits.contains($0.commit.commit) }
        Button {
          if anyOpen {
            model.collapsedCommits.formUnion(group.commits.map(\.commit.commit))
          } else {
            model.collapsedCommits.subtract(group.commits.map(\.commit.commit))
          }
        } label: {
          Image(systemName: anyOpen ? "rectangle.compress.vertical" : "rectangle.expand.vertical")
            .frame(width: 28, height: 28).touchTarget()
        }
        .buttonStyle(.plain)
        .disabled(group.commits.isEmpty)
        .accessibilityLabel(l.shared(anyOpen ? "git.commits.collapseAll" : "git.commits.expandAll"))
      }
      Button {
        model.byCommit.toggle()
      } label: {
        Image(systemName: model.byCommit ? "list.bullet" : "list.bullet.indent")
          .frame(width: 28, height: 28).touchTarget()
      }
      .buttonStyle(.plain)
      .accessibilityLabel(l.shared(model.byCommit ? "git.layout.allCommits" : "git.layout.byCommit"))
    }
  }

  /// How many commits are listed when only the newest were.
  private var partialCommits: Int? {
    guard let list = model.commitList, !list.commitsComplete else { return nil }
    return list.commits.count
  }

  private var partialText: String {
    var parts: [String] = []
    if model.comparison?.complete == false || model.commitList?.complete == false {
      parts.append(l.shared("git.partial"))
    }
    if let count = partialCommits { parts.append(l.shared("git.changes.commitsPartial", count)) }
    return l.sentences(parts)
  }
}

/// A commit row of the Committed section grouped by commit: its short id, its subject and how many changes it holds;
/// pressing it folds its changes.
private struct CommitRow: View {
  @Bindable var model: GitModel
  var group: ChangeSectionGroup.CommitGroup
  @Environment(\.localizer) private var l

  var body: some View {
    let folded = model.collapsedCommits.contains(group.commit.commit)
    Button {
      if folded {
        model.collapsedCommits.remove(group.commit.commit)
      } else {
        model.collapsedCommits.insert(group.commit.commit)
      }
    } label: {
      HStack(spacing: 6) {
        DisclosureChevron(expanded: !folded).frame(width: 12)
        Text(verbatim: shortCommit(group.commit.commit))
          .font(.system(.footnote, design: .monospaced)).foregroundStyle(.secondary)
        Text(verbatim: group.commit.subject).lineLimit(1).font(.subheadline)
        Spacer(minLength: 4)
        Text(verbatim: l.number(group.items.count)).font(.footnote).foregroundStyle(.secondary)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .listRowSeparator(.hidden)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      [l.isolated(shortCommit(group.commit.commit)), l.isolated(group.commit.subject), l.number(group.items.count)]
        .joined(separator: ", ")
    )
    .accessibilityExpanded(!folded)
  }
}

/// A folder's row of the list grouped by folder: its name (a chain of folders that each hold only the next is one),
/// open or folded; pressing it folds or unfolds it.
private struct FolderRow: View {
  @Bindable var model: GitModel
  var folder: ChangeFolder
  var open: Bool
  var depth: Int
  @Environment(\.localizer) private var l

  var body: some View {
    Button {
      if open {
        model.collapsedFolders.insert(folder.key)
      } else {
        model.collapsedFolders.remove(folder.key)
      }
    } label: {
      HStack(spacing: 6) {
        DisclosureChevron(expanded: open).frame(width: 12)
        Image(systemName: open ? "folder.fill" : "folder").foregroundStyle(.secondary).frame(width: 20)
        Text(verbatim: folder.name).lineLimit(1).truncationMode(.middle)
        Spacer(minLength: 0)
      }
      .padding(.leading, CGFloat(depth) * 16)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .listRowSeparator(.hidden)
    .listRowInsets(EdgeInsets(top: 3, leading: 10, bottom: 3, trailing: 10))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(folder.name)
    .accessibilityExpanded(open)
  }
}

/// A change's row: its icon, status letter, name and folder (or where it was renamed from), and the lines it adds and
/// removes. Grouped by folder it drops the folder, which its parent row carries instead.
private struct ChangeRow: View {
  var model: GitModel
  var item: ChangeItem
  var open: (FilesRoute) -> Void
  /// How far in the row sits: under a commit's row, under folders.
  var depth: Int
  var grouped: Bool
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    Button {
      open(.change(item.key))
    } label: {
      HStack(spacing: 8) {
        Image(systemName: symbol).foregroundStyle(.secondary).frame(width: 20)
        Text(verbatim: item.status.letter)
          .font(.system(.caption, design: .monospaced).weight(.bold)).foregroundStyle(
            ChangeStatusColour.of(item.status)
          )
          .frame(width: 14)
        VStack(alignment: .leading, spacing: 0) {
          Text(verbatim: item.name).lineLimit(1).truncationMode(.middle)
          if let detail {
            Text(verbatim: detail).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
          }
        }
        Spacer(minLength: 4)
        counts
      }
      .padding(.leading, CGFloat(depth) * 16)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .contextMenu {
      Button {
        copyToPasteboard(FilePaths.displayed(item.path))
        toasts?.show(kind: "path-copied", l.shared("common.pathCopied"))
      } label: {
        Label(l.shared("common.copyRelativePath"), systemImage: "doc.on.doc")
      }
    }
    .listRowSeparator(.hidden)
    .listRowInsets(EdgeInsets(top: 3, leading: 10, bottom: 3, trailing: 10))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityLabel)
  }

  private var symbol: String {
    switch item.pathKind {
    case .symlink: "link"
    case .submodule: "folder.badge.gearshape"
    default: FileIcon.symbol(forFile: item.name)
    }
  }

  /// The folder the file is in, or where a rename came from, or went, outside the project.
  private var detail: String? {
    switch item.renameDetail {
    case .from(let path): l.shared("git.row.from", l.isolated(path))
    case .fromOutside(let path): l.shared("git.row.fromOutside", l.isolated(path))
    case .toOutside(let path): l.shared("git.row.toOutside", l.isolated(path))
    case nil: grouped || item.folder.isEmpty ? nil : l.isolated(item.folder)
    }
  }

  @ViewBuilder
  private var counts: some View {
    if let stats = item.stats, stats.added > 0 || stats.removed > 0 {
      HStack(spacing: 4) {
        if stats.added > 0 { Text(verbatim: "+\(stats.added)").foregroundStyle(.green) }
        if stats.removed > 0 { Text(verbatim: "\u{2212}\(stats.removed)").foregroundStyle(.red) }
      }
      .font(.system(.caption, design: .monospaced))
      .environment(\.layoutDirection, .leftToRight)
    }
  }

  private var accessibilityLabel: String {
    let status = l.shared(item.status.key)
    var label =
      detail.map { l.shared("git.row.detail", l.isolated(item.name), status, $0) }
      ?? l.shared("git.row", l.isolated(item.name), status)
    if let stats = item.stats, stats.added > 0 || stats.removed > 0 {
      label = l.shared(
        "git.row.detailLines", label, l.shared("git.row.lines", String(stats.added), String(stats.removed)))
    }
    return label
  }
}

/// The colour of a status letter: green added, red deleted, amber modified, blue renamed, neutral untracked.
enum ChangeStatusColour {
  static func of(_ status: ChangeStatus) -> Color {
    switch status {
    case .added: .green
    case .deleted: .red
    case .modified: .orange
    case .renamed: .blue
    case .typeChanged: .purple
    case .untracked: .secondary
    case .conflicted: .red
    }
  }
}
