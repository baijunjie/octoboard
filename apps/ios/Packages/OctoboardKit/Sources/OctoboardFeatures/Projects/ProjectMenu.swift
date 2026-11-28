import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The actions of a project, as a project row's context menu ("The project's menu" in
/// `docs/product/sidebar-project-rows.md`): new session, focus mode, its archive, pin, git, rename, settings, memory
/// (while the memory setting is on), remove. Actions that open something on the daemon's machine (its folder, a system
/// terminal) are not offered. Open panel gives the right pane to the project and opens a panel of it, as the layout the
/// window is in does it (`NavigationState.openPanel`).
struct ProjectMenu: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  @Binding var navigation: NavigationState

  @Environment(\.localizer) private var l
  /// Whether the menu sits in the project's own focus-mode header, which has its own new-session button and is the
  /// focus mode already: those two items are left out.
  var inFocusHeader = false
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts
  @Environment(\.paneLayout) private var paneLayout

  var body: some View {
    let status = client.store.gitStatuses[project.id]
    if !inFocusHeader {
      Button {
        sheets?.present(
          SessionDialogs.newSession(
            client: client, navigation: $navigation, console: project.consoleId, project: project.id, owner: nil))
      } label: {
        Label(l.shared("sidebar.project.openSession"), systemImage: "plus.bubble")
      }
      Button {
        navigation.currentFocus = .project(project.id)
      } label: {
        Label(l.shared("sidebar.focus.enter"), systemImage: "scope")
      }
    }
    Button {
      navigation.archive = .project(project.id)
    } label: {
      Label(l.shared("sidebar.project.archive"), systemImage: "archivebox")
    }
    Divider()
    Button {
      setPinned(!project.pinned)
    } label: {
      Label(
        l.shared(project.pinned ? "sidebar.unpin" : "sidebar.pin"), systemImage: project.pinned ? "pin.slash" : "pin")
    }
    let panels = navigation.panelsToOffer(for: project.id, layout: paneLayout)
    if !panels.isEmpty {
      Menu {
        ForEach(panels, id: \.self) { panel in
          Button {
            withAnimation(motion(.snappy)) {
              navigation.openPanel(panel, for: project.id, layout: paneLayout)
            }
          } label: {
            Label(l.shared(panel.nameKey), systemImage: panel.symbol)
          }
        }
      } label: {
        Label(l.shared("sidebar.project.openPanel"), systemImage: "rectangle.trailinghalf.inset.filled")
          .flipsForRightToLeftLayoutDirection(true)
      }
    }
    if status?.repository == true {
      Menu {
        let pullBlock = ProjectGit.pullBlock(status)
        ReasonedMenuButton(
          title: l.shared("sidebar.project.pullBranch"), systemImage: "arrow.down.circle",
          reason: pullBlock.map { l.shared($0.messageKey) }, action: pull)
        Button {
          push()
        } label: {
          Label(l.shared("sidebar.project.pushBranch"), systemImage: "arrow.up.circle")
        }
        .disabled(status?.activity == .pushing)
        Button {
          sheets?.present(
            SheetRoute(id: "switch-branch") { BranchPickerDialog(client: client, project: project) })
        } label: {
          Label(l.shared("sidebar.project.switchBranch"), systemImage: "arrow.left.arrow.right")
        }
        Divider()
        Button(role: .destructive) {
          sheets?.present(
            SheetRoute(id: "restore-changes") { RestoreChangesDialog(client: client, project: project) })
        } label: {
          Label(l.shared("sidebar.project.restoreChanges"), systemImage: "arrow.uturn.backward")
        }
      } label: {
        Label(l.shared("sidebar.project.git"), systemImage: "arrow.triangle.branch")
      }
    }
    Divider()
    Button {
      sheets?.present(SheetRoute(id: "rename-project") { RenameProjectDialog(client: client, project: project) })
    } label: {
      Label(l.shared("sidebar.project.rename"), systemImage: "pencil")
    }
    Button {
      sheets?.present(ProjectDialogs.edit(client: client, project: project))
    } label: {
      Label(l.shared("sidebar.project.edit"), systemImage: "slider.horizontal.3")
    }
    // Offered only while the memory setting is on.
    if client.store.settings?.memoryEnabled == true {
      Button {
        sheets?.present(MemoryDialogs.project(client: client, project: project))
      } label: {
        Label(l.shared("sidebar.project.memory"), systemImage: "brain")
      }
    }
    Button(role: .destructive) {
      sheets?.present(ProjectDialogs.remove(client: client, project: project, navigation: $navigation))
    } label: {
      Label(l.shared("sidebar.project.remove"), systemImage: "trash")
    }
  }

  private func setPinned(_ pinned: Bool) {
    client.perform(
      .updateProject(.init(project: project.id, pinned: pinned)),
      failureTitle: l.shared(pinned ? "sidebar.project.pinFailedTitle" : "sidebar.project.unpinFailedTitle"))
  }

  /// Pulls the current branch. A branch that diverged asks for a merge first; the other outcomes are a notice.
  private func pull() {
    let client = client, project = project, l = l, sheets = sheets, toasts = toasts
    Task {
      do {
        guard case .projectBranchPulled(let pulled) = try await client.request(ProjectGit.pull(project.id)) else {
          return
        }
        switch PullResult(pulled.outcome) {
        case .needsMerge(let ahead, let behind):
          sheets?.present(
            SheetRoute(id: "pull-merge") {
              PullMergeDialog(client: client, project: project, ahead: ahead, behind: behind)
            })
        case let result:
          if let key = result.noticeKey { toasts?.show(kind: key, l.shared(key)) }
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
    let client = client, project = project, l = l, sheets = sheets, toasts = toasts
    Task {
      do {
        _ = try await client.request(ProjectGit.push(project.id))
        toasts?.show(kind: "sidebar.project.pushed", l.shared("sidebar.project.pushed"))
      } catch RequestError.daemon(let error) {
        client.report(error, title: l.shared("sidebar.project.pushFailedTitle"))
      } catch {
        // As `DeviceClient.perform` does: a request the connection dropped is not retried, and the fresh snapshot's
        // git status shows what became of it.
      }
    }
  }
}

extension EnvironmentValues {
  /// How the window lays the right pane out, set where that is decided (`DeviceScreen`), for the actions that open a
  /// panel.
  @Entry var paneLayout = PaneLayout(narrow: true)
}
