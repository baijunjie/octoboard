import OctoboardClient
import SwiftUI

/// The panel's header row: the Files and Changes tabs and the icon buttons of the mode on screen, then Refresh
/// ("The Files panel has one header row" in `docs/product/project-pane.md`).
struct FilesHeader: View {
  @Bindable var model: FilesModel
  var open: (FilesRoute) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    HStack(spacing: 2) {
      Picker(l.shared("browser.modes"), selection: $model.mode) {
        Text(verbatim: l.shared("browser.mode.files")).tag(FilesMode.files)
        Text(verbatim: l.shared("git.view.changes")).tag(FilesMode.git)
      }
      .pickerStyle(.segmented)
      .labelsHidden()
      Spacer(minLength: 4)
      switch model.mode {
      case .files:
        button(
          "line.3.horizontal.decrease.circle",
          label: model.filterVisible ? "browser.filter.hide" : "browser.filter.show",
          on: model.filterVisible
        ) {
          if model.filterVisible { model.closeFilter() } else { model.filterVisible = true }
        }
        button("magnifyingglass", label: "contentSearch.title") { open(.search(directory: nil)) }
        button("rectangle.compress.vertical", label: "browser.collapseAll", disabled: !model.tree.hasOpenFolder) {
          model.collapseAll()
        }
      case .git:
        button(
          "line.3.horizontal.decrease.circle", label: model.git.filterVisible ? "git.filter.hide" : "git.filter.show",
          on: model.git.filterVisible
        ) {
          if model.git.filterVisible {
            model.git.filterVisible = false
            model.git.filterText = ""
          } else {
            model.git.filterVisible = true
          }
        }
        if model.git.byFolder {
          let reach = model.git.folderReach
          button(
            reach.anyOpen ? "rectangle.compress.vertical" : "rectangle.expand.vertical",
            label: reach.anyOpen ? "browser.collapseAll" : "browser.expandAll", disabled: reach.keys.isEmpty
          ) {
            model.git.toggleAllFolders()
          }
        }
        button(
          model.git.byFolder ? "list.bullet" : "folder.badge.gearshape",
          label: model.git.byFolder ? "git.layout.flat" : "git.layout.tree"
        ) {
          model.git.byFolder.toggle()
        }
      }
      Button {
        Task {
          switch model.mode {
          case .files: await model.refresh(askedByPerson: true)
          case .git: await model.git.refresh(askedByPerson: true)
          }
        }
      } label: {
        RefreshGlyph(spinning: model.mode == .files ? model.refreshing : model.git.refreshing)
          .frame(width: 32, height: 32)
          .touchTarget()
      }
      .accessibilityLabel(l.shared("browser.refresh"))
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 4)
  }

  private func button(
    _ symbol: String, label: String, on: Bool = false, disabled: Bool = false, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .symbolVariant(on ? .fill : .none)
        .frame(width: 32, height: 32)
        .touchTarget()
    }
    .disabled(disabled)
    // A toggle's name says what pressing it does, so its state is not told again as a selection.
    .accessibilityLabel(l.shared(label))
  }
}
