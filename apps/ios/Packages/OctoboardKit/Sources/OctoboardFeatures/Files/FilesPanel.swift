import OctoboardClient
import SwiftUI

/// Where the Files panel's viewer goes from a row.
enum FilesRoute: Hashable {
  /// A file in the viewer.
  case file(FileTarget)
  /// Find in files, in the whole project or in a folder (a wire path).
  case search(directory: String?)
  /// A change of the Git mode, by its key in the list.
  case change(String)
}

/// The content of a project's Files panel: its file tree, Find in files and Git mode. The panel keeps its state in a
/// model that survives the view being rebuilt (`PanelModels`).
struct FilesPanel: View {
  let client: DeviceClient
  var project: String
  @Environment(\.panelModels) private var panelModels

  var body: some View {
    if let panelModels {
      FilesScreen(
        client: client, model: panelModels.model("files:\(project)") { FilesModel(client: client, project: project) })
    } else {
      LocalFilesPanel(client: client, project: project)
    }
  }
}

/// The panel with a model of its own, where no device keeps one (a preview).
private struct LocalFilesPanel: View {
  let client: DeviceClient
  var project: String
  @State private var model: FilesModel?

  var body: some View {
    if let model {
      FilesScreen(client: client, model: model)
    } else {
      Color.clear.onAppear { model = FilesModel(client: client, project: project) }
    }
  }
}

/// The panel's header, the mode on screen and the screens pushed over it.
private struct FilesScreen: View {
  let client: DeviceClient
  @Bindable var model: FilesModel
  @Environment(FilesViewerNavigation.self) private var viewer
  private var path: [FilesRoute] {
    get { viewer.path }
    nonmutating set {
      viewer.model = model
      viewer.path = newValue
    }
  }
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.selectedSessionID) private var selectedSession

  var body: some View {
    VStack(spacing: 0) {
      switch model.mode {
      case .files:
        FilesTreeView(client: client, model: model, open: { path.append($0) })
      case .git:
        GitChangesView(client: client, model: model.git, open: { path.append($0) })
      }
    }
    .modifier(FilesHeader(model: model, open: { path.append($0) }))
    // Add as context write into the selected session's composer, where it is this project's and shows one.
    .environment(
      \.composerInput,
      DeviceTerminals.of(client).inputComposer(selectedSession, project: model.project).map(ComposerInput.init)
    )
    .task {
      await model.start()
      if model.mode == .git { await model.git.start() }
      await model.becameVisible()
      #if DEBUG
        // `-demoOpenFile <path>` and `-demoOpenChange <index>` open a file or a change at launch, for screenshots.
        if let file = UserDefaults.standard.string(forKey: "demoOpenFile"), path.isEmpty {
          path.append(.file(FileTarget(project: model.project, path: file, fromTree: true)))
        }
        if UserDefaults.standard.object(forKey: "demoOpenChange") != nil, path.isEmpty {
          let index = UserDefaults.standard.integer(forKey: "demoOpenChange")
          if model.git.items.indices.contains(index) { path.append(.change(model.git.items[index].key)) }
        }
      #endif
      // What is on screen is read again every ten seconds while the panel is shown and the app is in front.
      while !Task.isCancelled {
        try? await Task.sleep(for: FilesModel.refreshEvery)
        guard scenePhase == .active, client.isConnected else { continue }
        switch model.mode {
        case .files: await model.autoRefresh()
        case .git: await model.git.autoRefresh()
        }
      }
    }
    // The Git mode follows the branch of the session selected in the sidebar (once per selection).
    .onChange(of: selectedSession, initial: true) { _, session in
      let ofProject = session.map { client.store.sessions[$0]?.projectId == model.project } ?? false
      Task { await model.git.sessionSelected(session, ofProject: ofProject, active: model.mode == .git) }
    }
    .onChange(of: model.mode) { _, mode in
      Task {
        if mode == .git {
          await model.git.start()
          await model.git.becameVisible()
          await model.git.follow(active: true)
        } else {
          await model.becameVisible()
        }
      }
    }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active { Task { await model.becameVisible() } }
    }
    .onChange(of: client.isConnected) { was, now in
      if now && !was { Task { await model.reconnected() } }
    }
    .onChange(of: model.git.scope.branch) {
      // Another branch is another list: a change open from the previous one closes.
      path.removeAll { if case .change = $0 { true } else { false } }
    }
  }
}

/// The split can move Files between navigation stacks while its viewer is still on screen.
@MainActor @Observable
private final class FilesViewerNavigation {
  var model: FilesModel?
  var path: [FilesRoute] = []
}

struct FilesViewerHost: ViewModifier {
  let client: DeviceClient
  let owner: PaneOwner?
  @State private var viewer = FilesViewerNavigation()

  func body(content: Content) -> some View {
    content
      .environment(viewer)
      .onChange(of: owner) { viewer.path.removeAll() }
      .background {
        if let model = viewer.model {
          FilesViewer(client: client, model: model, path: Bindable(viewer).path)
        }
      }
  }
}

private struct FilesViewer: View {
  let client: DeviceClient
  let model: FilesModel
  var reveal = ComposerReveal()
  @State private var quoted: SessionComposer?

  private func revealQuote() {
    if let quoted { reveal(quoted, focus: true) }
    quoted = nil
  }

  @Binding var path: [FilesRoute]
  var body: some View {
    Color.clear
      .allowsHitTesting(false)
      .toastSheet(isPresented: viewerPresented, onDismiss: revealQuote) {
        NavigationStack(path: viewerPath) {
          if let first = path.first {
            destination(first)
              .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                  CloseButton { path.removeAll() }
                }
              }
              .navigationDestination(for: FilesRoute.self) { destination($0) }
          }
        }
        .viewerSelection(client: client, project: model.project) { composer in
          quoted = composer
          path.removeAll()
        }
      }
  }

  /// Files keep their own stack in a sheet so opening a panel cannot change the session's navigation path.
  private var viewerPresented: Binding<Bool> {
    Binding(get: { !path.isEmpty }, set: { if !$0 { path.removeAll() } })
  }

  private var viewerPath: Binding<[FilesRoute]> {
    Binding(
      get: { Array(path.dropFirst()) },
      set: { subpath in
        if let first = path.first { path = [first] + subpath }
      })
  }

  @ViewBuilder
  private func destination(_ route: FilesRoute) -> some View {
    switch route {
    case .file(let target):
      // Only a file opened from the tree moves between the tree's files; moving replaces the shown file in place.
      FileViewerScreen(
        client: client, target: target,
        neighbours: target.fromTree
          ? { model.neighbours(of: $0) } : nil,
        move: { next in
          if !path.isEmpty { path[path.count - 1] = .file(next) }
        }
      )
      .id(target)
      // The file a viewer opened from the tree shows is the tree's selected file.
      .onAppear { if target.fromTree { model.selected = target.path } }
    case .search(let directory):
      ContentSearchView(
        client: client, model: model.content, directory: directory,
        open: { path.append(.file($0)) })
    case .change(let key):
      ChangeScreen(
        client: client, git: model.git, key: key, open: { path.append(.file($0)) },
        move: { next in
          if !path.isEmpty { path[path.count - 1] = .change(next) }
        })
    }
  }
}
