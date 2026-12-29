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
        LoadingIndicator()
          .accessibilityLabel(l.shared("git.loading"))
          .groupedPageBackground()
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
      LucideIcon.search.view(size: 17).foregroundStyle(.secondary)
      TextField(l.shared("git.filter.label"), text: $model.filterText)
        .fieldName(l.shared("git.filter.label"))
        .plainTextInput()
      if !model.filterText.isEmpty {
        Button {
          model.filterText = ""
        } label: {
          LucideIcon.x.actionIcon(size: 17).touchTarget()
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
          LucideIcon.circleAlert.view(size: 48)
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
      EmptyStateView(
        lucide: .gitFork, title: Text(verbatim: l.shared("git.notARepository")),
        message: Text(
          verbatim: l.shared("error.recovery.repository", named: ["terminal": l.shared("common.terminal")])))
    }
  }
}

/// Pulling the list refreshes it. The action is an environment value, which counts as changed each time its closure is
/// made and then replaces an open menu in the list, so it is made here, where nothing that changes is read.
private struct RefreshedByPerson: ViewModifier {
  let model: GitModel

  func body(content: Content) -> some View {
    content.refreshable { await model.refresh(askedByPerson: true) }
  }
}

/// The branch selector over the change list.
private struct ChangeListView: View {
  let client: DeviceClient
  @Bindable var model: GitModel
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let scope = model.scope
    let shown = model.shownItems
    let kept = keptSections(scope)
    let placeholder = listPlaceholder(scope, shown: shown, kept: kept)
    Group {
      if let placeholder {
        EmptyPanelList {
          details(scope)
        } status: {
          switch placeholder {
          case .refreshing:
            EmptyView()
          case .loading:
            LoadingIndicator().accessibilityLabel(l.shared("git.loading"))
          case .empty(let icon, let title, let message):
            EmptyStateView(
              lucide: icon, title: Text(verbatim: l.shared(title)), message: Text(verbatim: l.emptyMessage(message)))
          }
        }
      } else {
        List {
          details(scope)
          if scope.branch != nil {
            ForEach(ChangeSectionGroup.groups(shown, kept: kept)) { group in
              Section {
                // Keep the disclosure row in the section even when all its changes are folded away.
                SectionHeading(model: model, group: group)
                if !model.collapsedSections.contains(group.section) { rows(for: group) }
              }
            }
          }
        }
        .scrollEdgeFade()
        .listStyle(.insetGrouped)
        .listSectionSpacing(12)
        .contentMargins(.top, 12, for: .scrollContent)
        .declaresPageBackground(.groupedPage)
      }
    }
    .modifier(RefreshedByPerson(model: model))
  }

  private func details(_ scope: GitScope) -> some View {
    Section {
      BranchSelector(model: model, scope: scope)
      if let holder = scope.holder,
        scope.holderID != nil || model.uncommitted?.complete == false || !holder.scopePresent
      {
        WorktreeLine(model: model, scope: scope)
      }
      if let failure = model.uncommittedFailure {
        uncommittedFailure(failure)
      }
      branchStatus(scope: scope)
    } footer: {
      VStack(alignment: .leading, spacing: 4) {
        if let holder = scope.holder, holder.head == nil {
          Text(verbatim: l.shared("git.changes.unborn"))
        }
        notices(scope)
      }
    }
  }

  private enum ListPlaceholder {
    case loading
    case refreshing
    case empty(LucideIcon, String, String)
  }

  private func listPlaceholder(_ scope: GitScope, shown: [ChangeItem], kept: Set<ChangeSection>) -> ListPlaceholder? {
    guard shown.isEmpty else { return nil }
    if model.branches == nil || (scope.branch != nil && nothingYet(scope)) {
      guard model.items.isEmpty, kept.isEmpty, model.branchesFailure == nil, !failedAll else {
        return nil
      }
      // Keep the same scroll view while its refresh control is active.
      return model.refreshing ? .refreshing : .loading
    }
    guard scope.branch != nil else { return nil }
    if !model.items.isEmpty { return .empty(.searchX, "git.filter.noMatch", "search.noMatch") }
    guard kept.isEmpty, !failedAll else { return nil }
    return .empty(.fileCheck, "git.changes.empty", "git.changes")
  }

  /// The sections that keep their heading with no rows: Committed while its grouping control is available or its
  /// comparison failed.
  private func keptSections(_ scope: GitScope) -> Set<ChangeSection> {
    (model.hasCommits || model.comparisonFailure != nil || model.commitsFailure != nil) && model.filterText.isEmpty
      ? [.committed] : []
  }

  @ViewBuilder
  private func branchStatus(scope: GitScope) -> some View {
    if let failure = model.branchesFailure, model.branches == nil {
      FailureView(title: l.shared("git.branch.branchesFailed"), failure: failure) {
        Task { await model.refresh(askedByPerson: true) }
      }
    } else if model.branches != nil, scope.branch == nil {
      let empty = model.branches?.branches.isEmpty == true
      EmptyStateView(
        lucide: empty ? .gitFork : .gitBranch,
        title: Text(verbatim: l.shared(empty ? "git.branch.noBranches" : "git.changes.prompt")),
        message: Text(verbatim: empty ? l.emptyMessage("git.branches") : l.shared("git.changes.prompt.description")))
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
      switch scope.committed {
      case .noBase:
        Text(verbatim: l.shared("git.changes.noBase"))
      case .compare(let base, let kind, let branch):
        if kind == .empty { Text(verbatim: l.shared("git.changes.noRemote", l.isolated(FilePaths.displayed(branch)))) }
        if let comparison = model.comparison {
          if kind != .empty {
            HStack(spacing: 6) {
              Text(
                verbatim: l.shared(
                  "git.changes.base", l.isolated(FilePaths.displayed(comparison.left.branch)),
                  l.isolated(shortCommit(comparison.base)),
                  l.isolated(shortCommit(comparison.right.commit)))
              )
              if let gone = model.goneBranches.first {
                WarningMark(
                  title: l.shared("git.branch.deletedMark", l.isolated(FilePaths.displayed(gone))),
                  message: l.shared("git.branch.deleted", l.isolated(FilePaths.displayed(gone))))
              }
            }
          }
          if model.commitsLoading { Text(verbatim: l.shared("git.changes.listingCommits")) }
        } else if model.comparisonLoading, kind != .empty {
          Text(verbatim: l.shared("git.changes.comparing", l.isolated(FilePaths.displayed(base))))
        }
      case .none:
        EmptyView()
      }
    }
  }

  private func uncommittedFailure(_ failure: BrowseFailure) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Label {
        Text(verbatim: l.shared("git.error.list")).font(.subheadline.weight(.semibold))
      } icon: {
        LucideIcon.circleAlert.view(size: 16).foregroundStyle(SemanticForeground.dangerMark.color)
      }
      .labelStyle(.compactInline)
      Text(verbatim: failure.isChanging ? l.shared("git.error.changing") : l.failureText(failure))
        .font(.footnote).foregroundStyle(.secondary)
      if !failure.isChanging { FailureDetails(l.failureDetail(failure)) }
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

private struct BranchSelector: View {
  @Bindable var model: GitModel
  var scope: GitScope
  @Environment(\.localizer) private var l
  @Environment(\.toasts) private var toasts

  var body: some View {
    let branches = model.branches?.branches ?? []
    let failure = model.branches == nil ? nil : model.branchesFailure
    HStack(spacing: 0) {
      LabeledPicker(
        selection: Binding(
          get: { scope.branch ?? "" },
          set: { model.choose($0 == scope.ownBranch && model.chosen == nil ? nil : $0) })
      ) {
        // The current branch can be unborn or absent from a partial branch list.
        if !branches.contains(where: { $0.name == scope.branch }) {
          Text(verbatim: branchName)
            .tag(scope.branch ?? "").pickerOptionDisabled(true)
        }
        ForEach(branches, id: \.name) { branch in
          pickerOption(name: FilePaths.displayed(branch.name), detail: shortCommit(branch.commit)).tag(branch.name)
        }
      } label: {
        HStack(spacing: 0) {
          Text(verbatim: l.shared("git.changes.branch"))
          if failure != nil { FieldHelpSpace().frame(height: 1) }
        }
      }
      .disabled(branches.isEmpty)
      .accessibilityLabel(l.shared("git.changes.branch"))
      .accessibilityValue(branchName)
      .fieldLabelAccessory {
        if let failure {
          FailureMark(title: l.shared("git.branch.branchesFailed"), failure: failure) {
            Task { await model.refresh(askedByPerson: true) }
          }
        }
      }
      if let branch = scope.branch {
        Button {
          copyToPasteboard(FilePaths.displayed(branch))
          toasts?.success(kind: "branch-copied", l.shared("common.copied"))
        } label: {
          ListActionIcon(lucide: .copy)
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(l.shared("git.changes.copyBranch"))
      }
    }
    .padding(.trailing, 6)
    .groupedRowInsets(EdgeInsets())
  }

  private var branchName: String {
    if let branch = scope.branch { return FilePaths.displayed(branch) }
    return l.shared(model.branches == nil ? "git.loading" : "git.branch.choose")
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
      HStack(spacing: 0) {
        Text(verbatim: l.shared("git.changes.worktree"))
          .fixedSize(horizontal: false, vertical: true)
          .layoutPriority(1)
        if cut || !holder.scopePresent {
          WarningMark(
            title: markTitle(cut: cut, missing: !holder.scopePresent), message: markText(cut: cut, cause: missing)
          )
          .frame(width: touchTargetSide)
        }
        SidebarText(l.isolated(FilePaths.displayed(FilePaths.baseName(holder.root))), showsEnd: true)
          .environment(\.layoutDirection, .leftToRight)
          .foregroundStyle(.secondary)
          .frame(minWidth: 56, maxWidth: .infinity, alignment: .trailing)
          .padding(.leading, 8)
        PickerIndicator().fixedSize().hidden().padding(.leading, 8).padding(.trailing, 16)
        Button {
          copyToPasteboard(FilePaths.displayed(holder.root))
          toasts?.success(kind: "worktree-copied", l.shared("common.copied"))
        } label: {
          ListActionIcon(lucide: .copy)
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(l.shared("git.changes.copyWorktreePath"))
      }
      .groupedRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 6))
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

private enum ChangeLayout {
  static let chevronSize: CGFloat = 18
  static let spacing: CGFloat = 6
}

private struct ChangeIcon: View {
  let symbol: LucideIcon
  @ScaledMetric private var width: CGFloat = 20

  var body: some View {
    symbol.view(size: 18).foregroundStyle(Color.secondary).frame(width: width)
  }
}

/// Each level advances by the scaled chevron and its trailing gap, aligning a file with its parent folder icon.
private struct ChangeIndent: ViewModifier {
  let depth: Int
  @ScaledMetric private var chevronWidth = ChangeLayout.chevronSize

  func body(content: Content) -> some View {
    content.padding(.leading, CGFloat(depth) * (chevronWidth + ChangeLayout.spacing))
  }
}

/// A section's heading: its name and count, folding the section when pressed; Committed adds its grouping controls.
private struct SectionHeading: View {
  @Bindable var model: GitModel
  var group: ChangeSectionGroup
  @Environment(\.localizer) private var l

  var body: some View {
    let folded = model.collapsedSections.contains(group.section)
    let warning =
      group.section == .committed && model.comparisonFailure == nil
      && (!model.byCommit || model.commitsFailure == nil) && (filesCut || partialCommits != nil)
    HStack(spacing: 0) {
      Button(action: toggleSection) {
        HStack(spacing: ChangeLayout.spacing) {
          DisclosureChevron(expanded: !folded, size: ChangeLayout.chevronSize)
          Text(verbatim: l.shared(group.section.headingKey)).font(.headline).groupHeading()
          Text(verbatim: count).font(.subheadline.weight(.medium)).monospacedDigit().foregroundStyle(.secondary)
          if !warning { Spacer(minLength: 0) }
        }
        .padding(.leading, 14)
        .padding(.trailing, warning ? 0 : 14)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .layoutPriority(1)
      .accessibilityAddTraits(.isHeader)
      .accessibilityExpanded(!folded)
      if warning {
        WarningMark(title: l.shared("git.changes.cut.committed"), message: partialText)
          .accessibilityHint(Text(verbatim: partialText))
          .frame(minWidth: 44, minHeight: 44)
        Spacer(minLength: 0)
          .frame(minHeight: 44)
          .contentShape(Rectangle())
          .onTapGesture(perform: toggleSection)
          .accessibilityHidden(true)
      }
      if group.section == .committed {
        HStack(spacing: 0) { committedControls }.padding(.trailing, 6)
      }
    }
    .listRowInsets(EdgeInsets())
  }

  private func toggleSection() {
    if !model.collapsedSections.insert(group.section).inserted {
      model.collapsedSections.remove(group.section)
    }
  }

  private var visibleCommits: CommitList? {
    model.byCommit && model.hasCommits ? model.commitList : nil
  }

  private var filesCut: Bool {
    (visibleCommits?.complete ?? model.comparison?.complete) == false
  }

  private var count: String {
    if group.section == .committed, model.byCommit, !group.commits.isEmpty {
      let commits = l.number(group.commits.count)
      let overflow =
        partialCommits == group.commits.count
        && model.filterText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      return l.shared(
        "git.group.countWithCommits", l.number(group.items.count), overflow ? "\u{2066}\(commits)+\u{2069}" : commits)
    }
    return l.number(group.items.count)
  }

  @ViewBuilder
  private var committedControls: some View {
    if let failure = model.comparisonFailure {
      FailureMark(title: l.shared("git.changes.compareFailed"), failure: failure) {
        Task { await model.refresh(askedByPerson: true) }
      }
    } else if model.byCommit, let failure = model.commitsFailure {
      FailureMark(title: l.shared("git.changes.commitsFailed"), failure: failure) {
        Task { await model.refresh(askedByPerson: true) }
      }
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
          (anyOpen ? LucideIcon.chevronsDownUp : .chevronsUpDown).actionIcon(size: 18)
            .frame(width: 28, height: 28).touchTarget()
        }
        .buttonStyle(.plain)
        .disabled(group.commits.isEmpty)
        .accessibilityLabel(l.shared(anyOpen ? "git.commits.collapseAll" : "git.commits.expandAll"))
      }
      Button {
        model.byCommit.toggle()
      } label: {
        (model.byCommit ? LucideIcon.gitCommitVertical : .layers).actionIcon(size: 18)
          .frame(width: 28, height: 28).touchTarget()
      }
      .buttonStyle(.plain)
      .accessibilityLabel(l.shared(model.byCommit ? "git.layout.allCommits" : "git.layout.byCommit"))
    }
  }

  /// How many commits are listed when only the newest were.
  private var partialCommits: Int? {
    guard let list = visibleCommits, !list.commitsComplete else { return nil }
    return list.commits.count
  }

  private var partialText: String {
    var parts: [String] = []
    if filesCut {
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
      HStack(spacing: ChangeLayout.spacing) {
        DisclosureChevron(expanded: !folded, size: ChangeLayout.chevronSize)
        Text(verbatim: shortCommit(group.commit.commit))
          .font(.system(.footnote, design: .monospaced)).foregroundStyle(.secondary)
        Text(verbatim: group.commit.subject).lineLimit(1).font(.subheadline)
        Spacer(minLength: 4)
        Text(verbatim: l.number(group.items.count)).font(.footnote).foregroundStyle(.secondary)
      }
      .padding(.horizontal, 14)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .listRowInsets(EdgeInsets())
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
      HStack(spacing: ChangeLayout.spacing) {
        DisclosureChevron(expanded: open, size: ChangeLayout.chevronSize)
        ChangeIcon(symbol: open ? .folderOpen : .folder)
        Text(verbatim: folder.name).lineLimit(1).truncationMode(.middle)
        Spacer(minLength: 0)
      }
      .modifier(ChangeIndent(depth: depth))
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .listRowInsets(EdgeInsets(top: 2, leading: 14, bottom: 2, trailing: 14))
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
        ChangeIcon(symbol: symbol)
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
      .modifier(ChangeIndent(depth: depth))
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .contextMenu {
      Button {
        copyToPasteboard(FilePaths.displayed(item.path))
        toasts?.success(kind: "path-copied", l.shared("common.pathCopied"))
      } label: {
        Label(l.shared("common.copyRelativePath"), lucide: .copy)
      }
    }
    .listRowInsets(EdgeInsets(top: 2, leading: 14, bottom: 2, trailing: 14))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityLabel)
  }

  private var symbol: LucideIcon {
    switch item.pathKind {
    case .symlink: .fileSymlink
    case .submodule: .folderGit2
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
        if stats.added > 0 { Text(verbatim: "+\(stats.added)").foregroundStyle(SemanticForeground.successText.color) }
        if stats.removed > 0 {
          Text(verbatim: "\u{2212}\(stats.removed)").foregroundStyle(SemanticForeground.dangerText.color)
        }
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

/// Shared by the status letter in the list and the badge on the opened change.
enum ChangeStatusColour {
  static func of(_ status: ChangeStatus) -> Color {
    switch status {
    case .added: SemanticForeground.successText.color
    case .deleted, .conflicted: SemanticForeground.dangerText.color
    case .modified: SemanticForeground.warningText.color
    case .renamed, .typeChanged: .accentColor
    case .untracked: SemanticForeground.muted.color
    }
  }
}
