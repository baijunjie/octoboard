import OctoboardClient
import SwiftUI

extension EnvironmentValues {
  /// Pushed panels and third columns have their own toolbar. A replacement shares it with panel toggles.
  @Entry var panelHasNavigationBar = false
}

struct FilesHeader: ViewModifier {
  @Bindable var model: FilesModel
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.panelHasNavigationBar) private var inNavigation

  func body(content: Content) -> some View {
    layout(content)
      .background {
        #if os(iOS)
          if inNavigation && model.mode == .git {
            Color(uiColor: .systemGroupedBackground).ignoresSafeArea(.container, edges: .top)
          }
        #endif
      }
      .toolbar {
        if inNavigation {
          ToolbarItemGroup(placement: .topBarTrailingCompat) {
            actions
          }
        }
      }
  }

  @ViewBuilder
  private func layout(_ content: Content) -> some View {
    if inNavigation {
      if #available(iOS 26, macOS 26, *) {
        content.safeAreaBar(edge: .top, spacing: 0) { header }
      } else {
        content.safeAreaInset(edge: .top, spacing: 0) { header }
      }
    } else {
      VStack(spacing: 0) {
        header
        content
      }
    }
  }

  private var header: some View {
    HStack(spacing: 0) {
      Picker(l.shared("browser.modes"), selection: $model.mode) {
        Text(verbatim: l.shared("browser.mode.files")).tag(FilesMode.files)
        Text(verbatim: l.shared("git.view.changes")).tag(FilesMode.git)
      }
      .pickerStyle(.segmented)
      .systemPickerTint()
      .labelsHidden()
      if !inNavigation {
        actions
      }
    }
    .padding(.horizontal)
    .padding(.vertical, 8)
  }

  private func actionIcon(_ icon: LucideIcon) -> some View {
    icon.actionIcon()
      .frame(minWidth: inNavigation ? nil : touchTargetSide, minHeight: inNavigation ? nil : touchTargetSide)
      .contentShape(Rectangle())
  }

  @ViewBuilder
  private var actions: some View {
    Button {
      open(.search(directory: nil))
    } label: {
      actionIcon(.textSearch)
    }
    .accessibilityLabel(l.shared("contentSearch.title"))

    let shown = ShownItems(model, language: l.language)
    Menu {
      SteadyMenuItems(shown: shown, actions: model) { latest in items(shown, latest) }
    } label: {
      actionIcon(.ellipsisVertical)
    }
    .menuOrder(.fixed)
    .accessibilityLabel(l.shared("common.moreActions"))
  }

  /// What the menu's items show.
  private struct ShownItems: Equatable {
    enum Folders: Equatable {
      case fold, unfold
      /// No folder is in reach.
      case unavailable
    }

    var mode: FilesMode
    var filtering: Bool
    /// Whether Collapse all folders is available in the Files mode.
    var canCollapseAll = false
    /// What the item for every folder does in the Git mode; nil in the flat list, which has none.
    var folders: Folders?
    var language: String

    @MainActor
    init(_ model: FilesModel, language: String) {
      mode = model.mode
      self.language = language
      switch model.mode {
      case .files:
        filtering = model.filterVisible
        canCollapseAll = model.canCollapseAll
      case .git:
        filtering = model.git.filterVisible
        if model.git.byFolder {
          let reach = model.git.folderReach
          folders = reach.keys.isEmpty ? .unavailable : reach.anyOpen ? .fold : .unfold
        }
      }
    }
  }

  @ViewBuilder
  private func items(_ shown: ShownItems, _ latest: Latest<FilesModel>) -> some View {
    let filterIcon: LucideIcon = shown.filtering ? .funnelX : .funnel
    switch shown.mode {
    case .files:
      Button(l.shared(shown.filtering ? "browser.filter.hide" : "browser.filter.show"), lucide: filterIcon) {
        let model = latest.value
        if model.filterVisible { model.closeFilter() } else { model.filterVisible = true }
      }
      Button(l.shared("browser.collapseAll"), lucide: .chevronsDownUp) { latest.value.collapseAll() }
        .disabled(!shown.canCollapseAll)
    case .git:
      Button(l.shared(shown.filtering ? "git.filter.hide" : "git.filter.show"), lucide: filterIcon) {
        let git = latest.value.git
        git.filterVisible.toggle()
        if !git.filterVisible { git.filterText = "" }
      }
      if let folders = shown.folders {
        Button(
          l.shared(folders == .fold ? "browser.collapseAll" : "browser.expandAll"),
          lucide: folders == .fold ? .chevronsDownUp : .chevronsUpDown
        ) { latest.value.git.toggleAllFolders() }
        .disabled(folders == .unavailable)
      }
      Button(
        l.shared(shown.folders != nil ? "git.layout.flat" : "git.layout.tree"),
        lucide: shown.folders != nil ? .folderTree : .list
      ) { latest.value.git.byFolder.toggle() }
    }
    Divider()
    Button(l.shared("browser.refresh"), lucide: .refreshCw) {
      Task { [model = latest.value, mode = shown.mode] in
        switch mode {
        case .files: await model.refresh(askedByPerson: true)
        case .git: await model.git.refresh(askedByPerson: true)
        }
      }
    }
  }
}
