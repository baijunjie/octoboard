import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The actions of a project, as a project row's context menu ("The project's menu" in
/// `docs/product/sidebar-project-rows.md`): new session, pin, archive, copying, opening panels, Git, rename, settings, memory
/// (while the memory setting is on), remove. Actions that open something on the daemon's machine (its folder, a system
/// terminal) are not offered. Open panel gives the right pane to the project and opens a panel of it, as the layout the
/// window is in does it (`NavigationState.openPanel`).
struct ProjectMenu: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  @Binding var navigation: NavigationState
  /// The project whose changes the menu asks to restore, which its row presents (`confirmingRestore`).
  @Binding var restoring: ControlOutput.Project?

  @Environment(\.localizer) private var l
  var canOpenSession = true
  @Environment(\.sheets) private var sheets
  @Environment(\.screenQuestions) private var questions
  @Environment(\.toasts) private var toasts

  private struct ShownItems: Equatable {
    var canOpenSession: Bool
    var pinned: Bool
    var remoteUrl: String?
    var panels: [PanelKind]
    /// Nil where the project is not a repository, which has no Git submenu.
    var git: ShownGit?
    var memory: Bool
    var language: String
  }

  private struct ShownGit: Equatable {
    /// Why Pull is unavailable, as `ReasonedMenuButton` takes it.
    var pullReason: String?
    var pulling: Bool
    var pushing: Bool
    var restoring: Bool
  }

  private var shown: ShownItems {
    let status = client.store.gitStatuses[project.id]
    let confirmed = ConfirmedActions.of(client)
    return ShownItems(
      canOpenSession: canOpenSession, pinned: project.pinned, remoteUrl: project.remoteUrl,
      panels: navigation.panelsToOffer(for: project.id),
      git: status?.repository == true
        ? ShownGit(
          pullReason: ProjectGit.pullBlock(status).map { l.shared($0.messageKey) },
          pulling: confirmed.isRunning(.mergePull(project: project.id)), pushing: status?.activity == .pushing,
          restoring: confirmed.isRunning(.restoreChanges(project: project.id)))
        : nil,
      memory: client.store.settings?.memoryEnabled == true, language: l.language)
  }

  var body: some View {
    let shown = shown
    SteadyMenuItems(shown: shown, actions: self) { latest in items(shown, latest) }
  }

  @ViewBuilder private func items(_ shown: ShownItems, _ latest: Latest<Self>) -> some View {
    Button {
      latest.value.openSession()
    } label: {
      Label(l.shared("sidebar.project.openSession"), lucide: .plus)
    }
    .disabled(!shown.canOpenSession)
    Button {
      latest.value.togglePin()
    } label: {
      Label(l.shared(shown.pinned ? "sidebar.unpin" : "sidebar.pin"), lucide: shown.pinned ? .pinOff : .pin)
    }
    Button {
      latest.value.openArchive()
    } label: {
      Label(l.shared("sidebar.project.archive"), lucide: .archive)
    }
    Divider()
    Button {
      latest.value.copyName()
    } label: {
      Label(l.shared("sidebar.project.copyName"), lucide: .copy)
    }
    Button {
      latest.value.copyAbsolutePath()
    } label: {
      Label(l.shared("common.copyAbsolutePath"), lucide: .copy)
    }
    Divider()
    let repository = RepositoryPage(shown.remoteUrl)
    if let repository {
      Menu {
        Link(destination: repository.url) {
          Label {
            Text(verbatim: repository.title)
          } icon: {
            if let brand = repository.brand {
              Image(brand.imageName, bundle: .main)
            } else {
              Image(lucide: .globe)
            }
          }
        }
      } label: {
        Label(l.shared("common.openIn"), lucide: .squareArrowOutUpRight)
      }
    }
    Menu {
      ForEach(shown.panels, id: \.self) { panel in
        Button {
          latest.value.openPanel(panel)
        } label: {
          Label(l.shared(panel.nameKey), lucide: panel.symbol)
        }
      }
    } label: {
      Label(l.shared("sidebar.project.openPanel"), lucide: .panelRight)
        .flipsForRightToLeftLayoutDirection(true)
    }
    if let git = shown.git { gitMenu(git, latest) }
    if !shown.panels.isEmpty || shown.git != nil || repository != nil { Divider() }
    Button {
      latest.value.rename()
    } label: {
      Label(l.shared("sidebar.project.rename"), lucide: .pencil)
    }
    Button {
      latest.value.edit()
    } label: {
      Label(l.shared("sidebar.project.edit"), lucide: .settings2)
    }
    // Offered only while the memory setting is on.
    if shown.memory {
      Button {
        latest.value.openMemory()
      } label: {
        Label(l.shared("sidebar.project.memory"), lucide: .brain)
      }
    }
    Divider()
    Button(role: .destructive) {
      latest.value.remove()
    } label: {
      Label(l.shared("sidebar.project.remove"), lucide: .trash2)
    }
    .tint(.red)
  }

  private func gitMenu(_ git: ShownGit, _ latest: Latest<Self>) -> some View {
    Menu {
      ReasonedMenuButton(title: l.shared("sidebar.project.pullBranch"), lucide: .download, reason: git.pullReason) {
        latest.value.pull()
      }
      .disabled(git.pulling)
      Button {
        latest.value.push()
      } label: {
        Label(l.shared("sidebar.project.pushBranch"), lucide: .upload)
      }
      .disabled(git.pushing)
      Button {
        latest.value.switchBranch()
      } label: {
        Label(l.shared("sidebar.project.switchBranch"), lucide: .arrowLeftRight)
      }
      Divider()
      Button(role: .destructive) {
        latest.value.askToRestore()
      } label: {
        Label(l.shared("sidebar.project.restoreChanges"), lucide: .undo2)
      }
      .disabled(git.restoring)
      .tint(.red)
    } label: {
      Label(l.shared("sidebar.project.git"), lucide: .gitBranch)
    }
  }

  private func openSession() {
    sheets?.present(
      SessionDialogs.newSession(
        client: client, navigation: $navigation, workspace: project.workspaceId, project: project.id, owner: nil))
  }

  private func togglePin() {
    client.perform(
      .updateProject(.init(project: project.id, pinned: !project.pinned)),
      failureTitle: l.shared(project.pinned ? "sidebar.project.unpinFailedTitle" : "sidebar.project.pinFailedTitle"))
  }

  private func openArchive() { navigation.openArchive(.project(project.id)) }

  private func copyName() {
    copyToPasteboard(project.name)
    toasts?.success(kind: "project-name-copied", l.shared("sidebar.project.nameCopied"))
  }

  private func openPanel(_ panel: PanelKind) {
    withAnimation(motion(.snappy)) {
      navigation.openPanel(panel, for: project.id)
    }
  }

  private func switchBranch() {
    sheets?.present(SheetRoute(id: "switch-branch") { BranchPickerDialog(client: client, project: project) })
  }

  private func askToRestore() { restoring = project }

  private func rename() {
    sheets?.present(SheetRoute(id: "rename-project") { RenameProjectDialog(client: client, project: project) })
  }

  private func edit() { sheets?.present(ProjectDialogs.edit(client: client, project: project)) }

  private func openMemory() {
    sheets?.present(MemoryDialogs.project(client: client, navigation: $navigation, project: project))
  }

  private func remove() {
    sheets?.present(ProjectDialogs.remove(client: client, project: project, navigation: $navigation))
  }

  private func copyAbsolutePath() {
    Task {
      do {
        let response = try await client.request(FilesRequests.source(project.id), askedByPerson: true)
        guard case .projectSource(let reply) = response, reply.source.project == project.id else {
          client.report(
            DaemonError(code: "unexpected_reply", message: l.shared("error.unexpectedReply")),
            title: l.shared("common.copyFailed"))
          return
        }
        copyToPasteboard(FilePaths.displayed(reply.source.resolvedRoot))
        toasts?.success(kind: "path-copied", l.shared("common.pathCopied"))
      } catch RequestError.daemon(let refusal) {
        client.report(refusal, title: l.shared("common.copyFailed"))
      } catch {
        // Connection failures are already shown by the device's connection state.
      }
    }
  }

  /// Pulls the current branch. A branch that diverged asks for a merge first; the other outcomes are a notice.
  private func pull() {
    let client = client, project = project, l = l, questions = questions, toasts = toasts
    let branch = client.store.gitStatuses[project.id]?.branch
    Task {
      do {
        guard case .projectBranchPulled(let pulled) = try await client.request(ProjectGit.pull(project.id)) else {
          return
        }
        switch PullResult(pulled.outcome) {
        case .needsMerge(let ahead, let behind):
          questions?.ask(
            .init(project: project.id, name: project.name, branch: branch, ahead: ahead, behind: behind),
            merging: ConfirmedActions.of(client).isRunning(.mergePull(project: project.id)))
        case let result:
          if let key = result.noticeKey { toasts?.success(kind: key, l.shared(key)) }
        }
      } catch RequestError.daemon(let error) {
        client.report(error, title: l.shared("sidebar.project.pullFailedTitle"))
      } catch {
        // As `DeviceClient.perform` does: a request the connection dropped is not retried, and the fresh snapshot's
        // git status shows what became of it.
      }
    }
  }

  private func push() {
    let client = client, project = project, l = l, toasts = toasts
    Task {
      do {
        _ = try await client.request(ProjectGit.push(project.id))
        toasts?.success(kind: "sidebar.project.pushed", l.shared("sidebar.project.pushed"))
      } catch RequestError.daemon(let error) {
        client.report(error, title: l.shared("sidebar.project.pushFailedTitle"))
      } catch {
        // As `DeviceClient.perform` does: a request the connection dropped is not retried, and the fresh snapshot's
        // git status shows what became of it.
      }
    }
  }
}
